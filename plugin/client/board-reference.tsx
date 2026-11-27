import { boardAddressRoute } from './board-address.ts';
import { Action, useBoard, Words } from './board-ui.tsx';
import { referenceLabel } from './work-sources.ts';

export function Reference({ address, label = referenceLabel(address) }: { address: string; label?: string }) {
  const { openScreen } = useBoard();
  // Earlier writers could append a free-form location hint. Still open the source record.
  const target = boardAddressRoute(address) ?? (/^(?:chunk|digest|event|question):/.test(address)
    ? boardAddressRoute(address.split('#')[0]) : undefined);
  if (!target) return <Words tone="muted">{label}</Words>;
  return <Action label={label} onPress={() => openScreen(target)} />;
}
