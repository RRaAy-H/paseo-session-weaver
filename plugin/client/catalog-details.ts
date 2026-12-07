import { useLayoutEffect, useRef, useState } from 'react';
import { Platform, type View } from 'react-native';

// The gallery titles its Details card in the app language, and the SDK cannot translate host strings.
const detailsTitles = new Set(['Details', 'التفاصيل', 'Detalles', 'Détails', '詳細', '세부 정보', 'Detalhes', 'Подробности', '详情']);

const CANONICAL_DETAIL_KEYS: Record<string, string> = {
  version: 'version',
  'package version': 'version',
  版本: 'version',
  バージョン: 'version',
  버전: 'version',
  versión: 'version',
  versão: 'version',
  версия: 'version',
  source: 'source',
  来源: 'source',
  ソース: 'source',
  소스: 'source',
  fuente: 'source',
  origem: 'source',
  источник: 'source',
  license: 'license',
  许可证: 'license',
  ライセンス: 'license',
  라이선스: 'license',
  licencia: 'license',
  licence: 'license',
  licença: 'license',
  лицензия: 'license',
  updated: 'updated',
  更新: 'updated',
  更新于: 'updated',
  更新时间: 'updated',
  更新日: 'updated',
  업데이트: 'updated',
  actualizado: 'updated',
  atualizado: 'updated',
  'mis à jour': 'updated',
  обновлено: 'updated',
  repository: 'repository',
  仓库: 'repository',
  代码仓库: 'repository',
  リポジトリ: 'repository',
  저장소: 'repository',
  repositorio: 'repository',
  repositório: 'repository',
  dépôt: 'repository',
  репозиторий: 'repository',
  directory: 'directory',
  目录: 'directory',
};

type TextNodeLike = {
  nodeType?: number;
  textContent?: string | null;
  childNodes?: ArrayLike<TextNodeLike>;
};

type ElementLike = TextNodeLike & {
  getAttribute?: (name: string) => string | null;
  firstElementChild?: ElementLike | null;
  children?: ArrayLike<ElementLike>;
};

/** Maps a Details row label (English or localized Paseo host label) to a canonical dedup key. */
export function canonicalDetailKey(label: string | null | undefined): string {
  const normalized = (label ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalized) return '';
  return CANONICAL_DETAIL_KEYS[normalized] ?? normalized;
}

function firstTextLeaf(node: TextNodeLike | null | undefined): string {
  if (!node) return '';
  if (node.nodeType === 3) return node.textContent?.trim() ?? '';
  if (node.childNodes && node.childNodes.length > 0) {
    for (let i = 0; i < node.childNodes.length; i += 1) {
      const found = firstTextLeaf(node.childNodes[i]);
      if (found) return found;
    }
    return '';
  }
  return node.textContent?.trim() ?? '';
}

/** Extracts the canonical dedup key for a Details card row element. */
export function detailRowKey(row: ElementLike): string {
  const aria = row.getAttribute?.('aria-label');
  if (aria) return canonicalDetailKey(aria);
  return canonicalDetailKey(firstTextLeaf(row));
}

/** Collects canonical keys already present among Paseo's own rows inside the Details card. */
export function existingDetailKeys(card: ElementLike): Set<string> {
  const keys = new Set<string>();
  const children = card.children;
  if (!children) return keys;
  for (let i = 0; i < children.length; i += 1) {
    const key = detailRowKey(children[i]!);
    if (key) keys.add(key);
  }
  return keys;
}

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
 * (kept hidden) are placed in that card — automatically skipping any row whose
 * canonical label (`Version`, `Source`, `License`, `Updated`, `Repository`, etc.)
 * is already supplied by Paseo's own host Details card. `attached` tells the
 * caller to drop its own fallback Details section.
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
    const cardChanges = new MutationObserver(() => sync());
    const rowChanges = new MutationObserver(() => sync());

    const sync = () => {
      // Disconnect before mutating `card` so our own clone insertions never re-trigger `cardChanges`.
      cardChanges.disconnect();
      copies.forEach(copy => copy.remove());
      const present = existingDetailKeys(card);
      copies = Array.from(hidden.children)
        .filter((row) => {
          const key = detailRowKey(row);
          return !key || !present.has(key);
        })
        .map((row) => card.appendChild(row.cloneNode(true) as Element));
      setAttached(true);
      cardChanges.observe(card, { childList: true });
    };

    sync();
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
