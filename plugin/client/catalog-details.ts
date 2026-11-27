import { useLayoutEffect, useRef, useState } from 'react';
import { Platform, type View } from 'react-native';

// The gallery titles its Details card in the app language, and the SDK cannot translate host strings.
const detailsTitles = new Set(['Details', 'التفاصيل', 'Detalles', 'Détails', '詳細', '세부 정보', 'Detalhes', 'Подробности', '详情']);

function findDetailsCard(rows: HTMLElement) {
  // The plugin page is the nearest ancestor that also holds the plugin's name in its header.
  let page = rows.parentElement;
  while (page && !page.querySelector('[data-testid="plugin-page-name"]')) page = page.parentElement;
  let branch: Element = rows;
  while (branch.parentElement && branch.parentElement !== page) branch = branch.parentElement;
  for (let section = branch.nextElementSibling; section; section = section.nextElementSibling) {
    const header = section.children[0], content = section.children[1];
    if (content?.childElementCount === 1 && detailsTitles.has(header.textContent?.trim() ?? '')) return content.firstElementChild;
  }
  return null;
}

/**
 * On web, the gallery renders a Details card after this plugin's content. The
 * SDK cannot add rows to it, so copies of the rows rendered inside `source`
 * (kept hidden) are placed in that card. `attached` tells the caller to drop
 * its own copy of the rows.
 */
export function useCatalogDetails(embedded: boolean) {
  const source = useRef<View>(null);
  const [attached, setAttached] = useState(false);
  useLayoutEffect(() => {
    if (!embedded || Platform.OS !== 'web') return;
    const hidden = source.current as unknown as HTMLElement | null;
    const card = hidden && findDetailsCard(hidden);
    if (!hidden || !card) return;
    let copies: Element[] = [];
    const copy = () => {
      copies.forEach(copy => copy.remove());
      copies = Array.from(hidden.children, row => card.appendChild(row.cloneNode(true) as Element));
      setAttached(true);
    };
    // Listing rows can arrive after the page mounts: stay below them.
    const stayLast = () => { if (card.lastElementChild !== copies[copies.length - 1]) card.append(...copies); };
    copy();
    const cardChanges = new MutationObserver(stayLast);
    // Theme, layout and host changes re-render the hidden rows.
    const rowChanges = new MutationObserver(copy);
    cardChanges.observe(card, { childList: true });
    rowChanges.observe(hidden, { childList: true, subtree: true, characterData: true, attributes: true });
    return () => {
      cardChanges.disconnect();
      rowChanges.disconnect();
      copies.forEach(copy => copy.remove());
      setAttached(false);
    };
  }, [embedded]);
  return { source, attached };
}
