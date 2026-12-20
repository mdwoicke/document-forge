// One line on Role home: how many questions wait on this role and how long the oldest has been open, with a link to the
// list. Says nothing when the role has none.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { QuestionQueue } from '@shared/questionqueue.ts';
import { Button } from '../../components/primitives.tsx';
import { useOnGraphChange } from '../../store/removal.ts';
import { questionsApi } from './questions-api.ts';
import { findRole, noticeText, roleParam } from './questions-logic.ts';
import '../../styles/questions.css';

export function QuestionAgeNotice({ role }: { role: string }) {
  const { key = '' } = useParams();
  const [queue, setQueue] = useState<QuestionQueue>();
  const [failed, setFailed] = useState(false);
  const ask = useRef(0);
  const load = useCallback(() => {
    const mine = ++ask.current;
    setFailed(false);
    questionsApi.get(key).then((q) => { if (mine === ask.current) setQueue(q); }).catch(() => { if (mine === ask.current) { setQueue(undefined); setFailed(true); } });
  }, [key]);
  useEffect(() => { setQueue(undefined); load(); return () => { ask.current++; }; }, [load]);
  useOnGraphChange(load);

  if (failed) return <p className="qq-notice small muted">How long this role&apos;s questions have been open could not be loaded. <Button size="sm" variant="ghost" onClick={load}>Try again</Button></p>;
  const text = queue && noticeText(queue, role);
  if (!queue || !text) return null;
  return <p className="qq-notice small" data-testid="question-age-notice">{text} <Link to={`/p/${key}/questions?role=${encodeURIComponent(roleParam(findRole(queue, role)!))}`}>See {queue.items.filter((x) => x.roleKey === findRole(queue, role)!.key).length === 1 ? 'it' : 'them'}</Link></p>;
}
