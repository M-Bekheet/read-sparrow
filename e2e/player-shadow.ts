import type { Page } from '@playwright/test';

/**
 * The floating player lives in a closed shadow root, which page scripts and Playwright locators
 * cannot enter. The DevTools protocol can (`DOM.getDocument` with `pierce`), so layout checks read
 * the player's boxes through it.
 */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DomNode {
  nodeId: number;
  attributes?: string[];
  children?: DomNode[];
  shadowRoots?: DomNode[];
  contentDocument?: DomNode;
}

function findNode(node: DomNode, test: (candidate: DomNode) => boolean): DomNode | null {
  if (test(node)) return node;
  for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? []), ...(node.contentDocument ? [node.contentDocument] : [])]) {
    const found = findNode(child, test);
    if (found !== null) return found;
  }
  return null;
}

/** Boxes, in viewport CSS pixels, of the elements matching `selector` inside the player. */
export async function playerBoxes(page: Page, selector: string): Promise<Box[]> {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })) as { root: DomNode };
    const host = findNode(root, (node) => (node.attributes ?? []).includes('data-read-sparrow-player'));
    const shadow = host?.shadowRoots?.[0];
    if (shadow === undefined) throw new Error('player shadow root not found');
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: shadow.nodeId, selector });
    const boxes: Box[] = [];
    for (const nodeId of nodeIds) {
      const { quads } = await cdp.send('DOM.getContentQuads', { nodeId }).catch(() => ({ quads: [] as number[][] }));
      const quad = quads[0];
      if (quad === undefined) continue;
      const xs = [quad[0], quad[2], quad[4], quad[6]] as number[];
      const ys = [quad[1], quad[3], quad[5], quad[7]] as number[];
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      boxes.push({ x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y });
    }
    return boxes;
  } finally {
    await cdp.detach();
  }
}
