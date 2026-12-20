// Run AFTER stage-t3.mjs and with the server stopped: gives the sample questions varied ages for the T3 pictures of capture.mjs.
// Usage: node docs/manual/age-questions.mjs <data folder of a private copy>. It edits the database directly, so it refuses the live data folder.
// Moves created_at of the listed questions back, and the same date inside their own node_history rows, so the clock still
// reads one consistent story. One question loses its history on purpose, to show "Not recorded".
import { DatabaseSync } from 'node:sqlite';
import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
const dir = process.argv[2] && existsSync(process.argv[2]) ? realpathSync(resolve(process.argv[2])).replaceAll('\\', '/') : '';
if (!dir || /\/delivery-forge\/data$/i.test(dir)) { console.error('Give the data folder of a private copy, never the live one.'); process.exit(2); }
// id: [working-ish days back it was raised, days back it was accepted as an assumption or re-addressed]
const BACK = {
  'Q-01': [26, 24], 'Q-02': [19, 17], 'Q-03': [26, 24], 'Q-04': [12, 11], 'Q-05': [12, 11], 'Q-06': [33, 20], 'Q-09': [5, 4], 'Q-10': [19, 10], 'Q-14': [9, 8], 'Q-15': [9, 8],
  'Q-16': [5, 4], 'Q-17': [33, 30], 'Q-18': [17], 'Q-19': [4], 'Q-20': [26, 12], 'Q-21': [40, 24], 'Q-23': [11], 'Q-25': [6], 'Q-26': [24, 5], 'Q-27': [3], 'Q-28': [13], 'Q-30': [33], 'Q-31': [2],
};
const LOST = 'Q-22';
const iso = (n) => new Date(Date.now() - n * 86400000).toISOString();
const db = new DatabaseSync(join(dir, 'forge.db'));
const pid = db.prepare("select id from projects where key = 'HEFI'").get().id;
db.exec('begin');
for (const [id, [raised, changed]] of Object.entries(BACK)) {
  const made = iso(raised);
  db.prepare('update nodes set created_at = ? where project_id = ? and id = ?').run(made, pid, id);
  const rows = db.prepare('select rev, snapshot from node_history where project_id = ? and id = ? order by rev').all(pid, id);
  const now = JSON.parse(db.prepare('select data from nodes where project_id = ? and id = ?').get(pid, id).data);
  const states = [...rows.map((r) => JSON.parse(r.snapshot)), { data: now }];
  let at = made;
  rows.forEach((r, i) => {
    const a = states[i].data; const b = states[i + 1].data;
    if (changed !== undefined && ((!a.answer && b.answer) || a.readdressedTo !== b.readdressedTo)) at = iso(changed);
    db.prepare('update node_history set at = ?, snapshot = ? where project_id = ? and id = ? and rev = ?').run(at, JSON.stringify({ ...states[i], createdAt: made }), pid, id, r.rev);
  });
}
db.prepare('delete from node_history where project_id = ? and id = ?').run(pid, LOST);
db.exec('commit'); db.close();
console.log(`Moved ${Object.keys(BACK).length} questions back in ${dir}; ${LOST} has no history now.`);
