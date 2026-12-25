// The register as a CSV file, behind a warning: the file holds real names and leaves the app's protection.
import { useState } from 'react';
import { api, messageOf } from '../../../api/client.ts';
import { Button } from '../../../components/primitives.tsx';
import { Dialog } from '../../../components/Dialog.tsx';

export function DownloadDialog({ projectKey, onClose, onDone }: { projectKey: string; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const download = async () => {
    setBusy(true); setFailed(undefined);
    try {
      const { fileName, blob } = await api.plan.stakeholdersCsv(projectKey);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = fileName; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onDone(); onClose();
    } catch (e) { setFailed(`The register was not downloaded. ${messageOf(e)}`); setBusy(false); }
  };
  return (
    <Dialog open onClose={onClose} title="Download the register" footer={(
      <>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" data-testid="sh-download" disabled={busy} onClick={download}>{busy ? 'Downloading' : 'Download'}</Button>
      </>
    )}>
      <p>This file holds real names. Once it is downloaded it is outside the app's protection: store and send it as you would any list of people.</p>
      {failed && <p className="stk-err" role="alert">{failed}</p>}
    </Dialog>
  );
}
