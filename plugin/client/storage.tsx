import { useEffect, useState } from 'react';
import { useRpc } from '@getpaseo/plugin/client';
import { SettingsAction, SettingsInput, SettingsRow, SettingsSection } from '@getpaseo/plugin/client/ui';
import { localTime } from '../../src/shared/board-time.ts';
import type { RpcOutput } from '@getpaseo/plugin';
import { storageState } from '../shared/settings.ts';

const MIB = 1024 * 1024;
type Usage = NonNullable<RpcOutput<typeof storageState>>;

export function StorageSettings({ limit, saving, save }: { limit: number; saving: boolean; save: (limit: number) => void }) {
  const read = useRpc(storageState);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [value, setValue] = useState(String(limit / MIB));
  const [preview, setPreview] = useState<Usage['preview']>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const bytes = Math.round(Number(value) * MIB);
  useEffect(() => {
    let active = true;
    const poll = () => read({}).then(result => { if (active) setUsage(result); })
      .catch(() => { if (active) setError('Could not read storage usage'); });
    void poll();
    const timer = setInterval(poll, 5000);
    return () => { active = false; clearInterval(timer); };
  }, [read]);

  async function update() {
    if (preview || bytes >= limit) { save(bytes); setPreview(undefined); return; }
    setLoading(true);
    try {
      const state = await read({ previewLimit: bytes });
      if (!state?.preview) { setError('The center is starting. Try again.'); return; }
      if (state.preview.used > bytes) setPreview(state.preview);
      else save(bytes);
    } catch { setError('Could not estimate cleanup size. Try again.'); }
    finally { setLoading(false); }
  }

  return <SettingsSection title="Tool detail storage">
    <SettingsRow label={usage ? `Used ${(usage.used / MIB).toFixed(2)} MiB of ${limit / MIB} MiB` : 'Loading usage…'}
      hint={usage ? `Oldest retained: ${usage.oldest ? localTime(usage.oldest) : 'None'}${usage.blocked ? '. Increase the limit to cover retained data.' : ''}` : undefined} error={error || undefined} />
    <SettingsInput label="Storage limit (MiB)" initialValue={value} disabled={loading || saving}
      onChangeText={text => { setValue(text); setPreview(undefined); setError(''); }} />
    {preview && <SettingsRow label={`Estimated cleanup: ${preview.clearBytes} bytes. Oldest remaining: ${preview.oldest ? localTime(preview.oldest) : 'None'}`} />}
    <SettingsAction label="Update storage limit" actionLabel={preview ? 'Confirm cleanup and save' : 'Apply limit'}
      disabled={!usage || saving || loading || !Number.isSafeInteger(bytes) || bytes <= 0 || bytes === limit} onPress={() => void update()} />
    {preview && <SettingsAction label="Keep current limit" actionLabel="Cancel" onPress={() => setPreview(undefined)} />}
  </SettingsSection>;
}
