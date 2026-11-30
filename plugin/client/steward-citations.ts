import { boardAddressRoute } from './board-address.ts';

export type Citation = {
  text: string;
  route: NonNullable<ReturnType<typeof boardAddressRoute>>;
  address: string;
};

// Keep code blocks and web URLs intact. Only board addresses can become actions.
// Capture the entire candidate so a malformed turn doesn't link to its valid prefix.
const tokens = /```[\s\S]*?(?:```|$)|!?\[([^\]\n]+)\]\(([^()\s]+)\)|`([^`\n]+)`|\b[a-z][a-z\d+.-]*:\/\/[^\s<>)]+|\b(?:[Tt]imeline)\s+(#[1-9]\d*(?![\w#]|\.\d)(?:[ \t]*[,，][ \t]*#[1-9]\d*(?![\w#]|\.\d))*)|(?:s:|digest:|chunk:|event:|question:|[pmtbdq]_)[\w:@#./-]+/g;

export function stewardCitations(message: string): Array<string | Citation> {
  const parts: Array<string | Citation> = [];
  let end = 0;
  for (const match of message.matchAll(tokens)) {
    const [token, label, destination, code, events] = match;
    if (token.startsWith('!') || token.startsWith('```') || token.includes('://')) continue;
    if (events) {
      for (const id of token.matchAll(/#(\d+)/g)) {
        if (!Number.isSafeInteger(Number(id[1]))) continue;
        const address = 'event:' + id[1];
        const route = boardAddressRoute(address);
        if (!route) continue;
        const start = match.index + id.index;
        if (start > end) parts.push(message.slice(end, start));
        parts.push({ text: id[0], address, route });
        end = start + id[0].length;
      }
      continue;
    }
    // Plain citations can follow punctuation or Chinese prose, never part of a path or identifier.
    if (!destination && !code && /[\w@#:/.-]/.test(message[match.index - 1] ?? '')) continue;
    const address = destination ?? code ?? token.replace(/\.+$/, '');
    const route = boardAddressRoute(address);
    if (!route) continue;
    if (match.index > end) parts.push(message.slice(end, match.index));
    parts.push({ text: label ?? address, address, route });
    end = match.index + (destination || code ? token.length : address.length);
  }
  if (end < message.length) parts.push(message.slice(end));
  return parts;
}
