// The Path graph drawn without SVG: boxes and straight segments only. Placing and routing are kept apart so the page
// can size the boxes to the room it has once it knows how many layers and rows there are.

/** An outcome as the graph sees it: its id and the ids of the outcomes it requires. */
export type PathNode = { id: string; requires: readonly string[] };

/** One place in a layer: an outcome, or a pass that carries a line across a layer it skips. */
export type Slot = { id: string; isPass: boolean };

export type Placement = {
  /** First to last (left to right, or top to bottom); each layer's slots in row order. */
  layers: Slot[][];
  /** Requirement lines, each between slots of adjacent layers: [required, requiring]. */
  links: Array<[string, string]>;
};

/**
 * Layers the outcomes by their longest chain of requirements, so an outcome stands one layer after the last thing it
 * waits for. A line that would skip layers is cut into passes, one per skipped layer, so that every line only ever
 * crosses the gap between two neighbouring layers and never runs through a box. Within a layer, a slot sits at the mean
 * row of what it requires (ties keep the given order), which keeps lines short and seldom crossing. Requirements on
 * outcomes not given (hidden below the line, or deleted) are drawn as nothing.
 */
export function placeOutcomes(nodes: readonly PathNode[]): Placement {
  const known = new Set(nodes.map((node) => node.id));
  const requires = new Map(nodes.map((node) => [node.id, [...new Set(node.requires)].filter((id) => known.has(id))]));
  const layerOf = new Map<string, number>();
  // The server refuses a requirement that closes a loop, so the recursion ends.
  const depth = (id: string): number => {
    const placed = layerOf.get(id);
    if (placed !== undefined) return placed;
    const layer = Math.max(-1, ...requires.get(id)!.map(depth)) + 1;
    layerOf.set(id, layer);
    return layer;
  };
  for (const node of nodes) depth(node.id);

  const layers: Slot[][] = Array.from({ length: nodes.length === 0 ? 0 : Math.max(...layerOf.values()) + 1 }, () => []);
  const links: Array<[string, string]> = [];
  for (const node of nodes) layers[layerOf.get(node.id)!].push({ id: node.id, isPass: false });
  for (const node of nodes) {
    for (const required of requires.get(node.id)!) {
      let from = required;
      for (let layer = layerOf.get(required)! + 1; layer < layerOf.get(node.id)!; layer++) {
        const pass = `${required}>${node.id}@${layer}`;
        layers[layer].push({ id: pass, isPass: true });
        links.push([from, pass]);
        from = pass;
      }
      links.push([from, node.id]);
    }
  }
  for (let layer = 1; layer < layers.length; layer++) {
    const rowOf = new Map(layers[layer - 1].map((slot, row) => [slot.id, row]));
    const meanRow = (id: string): number => {
      const rows = links.filter(([, to]) => to === id).map(([from]) => rowOf.get(from)!);
      return rows.reduce((sum, row) => sum + row, 0) / rows.length;
    };
    // Every slot past the first layer requires something in the layer before it: that is how its layer was found.
    layers[layer] = layers[layer].map((slot) => ({ slot, row: meanRow(slot.id) })).sort((a, b) => a.row - b.row).map(({ slot }) => slot);
  }
  return { layers, links };
}

export type Sizes = {
  /** Layers left to right (desktop) or top to bottom (narrow). */
  isVertical: boolean;
  nodeWidth: number;
  nodeHeight: number;
  /** Between layers: where the lines turn. */
  layerGap: number;
  /** Between the slots of one layer. */
  rowGap: number;
  /** Around the whole graph. */
  padding: number;
};
export type Box = { left: number; top: number; width: number; height: number };
/** A straight line from (`left`, `top`), `length` long, across or down. */
export type Segment = { left: number; top: number; length: number; isVertical: boolean };
export type Drawing = { width: number; height: number; boxes: Map<string, Box>; segments: Segment[] };

/**
 * Where each outcome's box goes and the lines between them. Each layer is centred across the tallest one. A line leaves
 * the side of a box facing the next layer, turns at right angles inside the gap, and enters the next box's facing
 * side; each outcome a gap's lines start from gets its own track in that gap, so two lines that turn there are told
 * apart. Lines into one box meet at its side.
 */
export function routePath({ layers, links }: Placement, sizes: Sizes): Drawing {
  const { isVertical, layerGap, rowGap, padding } = sizes;
  // "Main" runs along the layers, "cross" along the rows of one layer.
  const [mainSize, crossSize] = isVertical ? [sizes.nodeHeight, sizes.nodeWidth] : [sizes.nodeWidth, sizes.nodeHeight];
  const rows = Math.max(0, ...layers.map((layer) => layer.length));
  const at = new Map<string, { layer: number; main: number; cross: number }>();
  layers.forEach((layer, index) => layer.forEach((slot, row) => at.set(slot.id, {
    layer: index, main: padding + index * (mainSize + layerGap), cross: padding + ((rows - layer.length) * (crossSize + rowGap)) / 2 + row * (crossSize + rowGap),
  })));
  const centre = (id: string): number => at.get(id)!.cross + crossSize / 2;

  const segments: Segment[] = [];
  const line = (main: number, cross: number, length: number, isAlongMain: boolean): void => {
    const isDown = isAlongMain === isVertical;
    segments.push(isVertical ? { left: cross, top: main, length, isVertical: isDown } : { left: main, top: cross, length, isVertical: isDown });
  };
  for (const layer of layers) for (const slot of layer.filter((each) => each.isPass)) line(at.get(slot.id)!.main, centre(slot.id), mainSize, true);
  for (let gap = 0; gap < layers.length - 1; gap++) {
    const start = padding + gap * (mainSize + layerGap) + mainSize;
    const crossing = links.filter(([from]) => at.get(from)!.layer === gap);
    const sources = [...new Set(crossing.map(([from]) => from))].sort((a, b) => at.get(a)!.cross - at.get(b)!.cross);
    for (const [from, to] of crossing) {
      const [a, b] = [centre(from), centre(to)];
      if (a === b) {
        line(start, a, layerGap, true);
        continue;
      }
      const track = start + Math.round((layerGap * (sources.indexOf(from) + 1)) / (sources.length + 1));
      line(start, a, track - start, true);
      line(track, Math.min(a, b), Math.abs(b - a), false);
      line(track, b, start + layerGap - track, true);
    }
  }

  const boxes = new Map<string, Box>();
  for (const layer of layers) {
    for (const slot of layer.filter((each) => !each.isPass)) {
      const { main, cross } = at.get(slot.id)!;
      boxes.set(slot.id, isVertical ? { left: cross, top: main, width: crossSize, height: mainSize } : { left: main, top: cross, width: mainSize, height: crossSize });
    }
  }
  const mainExtent = layers.length === 0 ? 0 : 2 * padding + layers.length * mainSize + (layers.length - 1) * layerGap;
  const crossExtent = rows === 0 ? 0 : 2 * padding + rows * crossSize + (rows - 1) * rowGap;
  return { width: isVertical ? crossExtent : mainExtent, height: isVertical ? mainExtent : crossExtent, boxes, segments };
}

export type LayoutOptions = {
  isVertical: boolean;
  /** Container width available for placing boxes. */
  availableWidth: number;
  minNodeWidth: number;
  maxNodeWidth: number;
  nodeHeight: number;
  layerGap: number;
  rowGap: number;
  padding: number;
};

/**
 * Lays out the Path graph: outcomes linked by dependencies form the layered DAG (`placeOutcomes` + `routePath`), while
 * independent outcomes (requiring nothing shown and required by nothing shown) sit side by side in balanced horizontal
 * rows instead of stacking vertically in a single column.
 */
export function layoutPath(nodes: readonly PathNode[], options: LayoutOptions): Drawing {
  if (nodes.length === 0) return { width: 0, height: 0, boxes: new Map(), segments: [] };
  const known = new Set(nodes.map((node) => node.id));
  const hasEdge = new Set<string>();
  for (const node of nodes) {
    for (const required of node.requires) {
      if (known.has(required)) {
        hasEdge.add(node.id);
        hasEdge.add(required);
      }
    }
  }
  const connected = nodes.filter((node) => hasEdge.has(node.id));
  const independent = nodes.filter((node) => !hasEdge.has(node.id));
  const { isVertical, availableWidth, minNodeWidth, maxNodeWidth, nodeHeight, layerGap, rowGap, padding } = options;

  let dag: Drawing | null = null;
  if (connected.length > 0) {
    const placement = placeOutcomes(connected);
    const rows = Math.max(1, ...placement.layers.map((layer) => layer.length));
    const across = isVertical ? rows : placement.layers.length;
    const gap = isVertical ? rowGap : layerGap;
    const nodeWidth = Math.max(minNodeWidth, Math.min(maxNodeWidth, Math.floor((availableWidth - 2 * padding - (across - 1) * gap) / across)));
    dag = routePath(placement, { isVertical, nodeWidth, nodeHeight, layerGap, rowGap, padding });
  }

  let grid: Drawing | null = null;
  if (independent.length > 0) {
    const colGap = rowGap;
    const inner = Math.max(minNodeWidth, availableWidth - 2 * padding);
    const maxCols = Math.max(1, Math.min(independent.length, Math.floor((inner + colGap) / (minNodeWidth + colGap))));
    const rowCount = Math.ceil(independent.length / maxCols);
    const cols = Math.ceil(independent.length / rowCount);
    const boxWidth = Math.max(minNodeWidth, Math.min(maxNodeWidth, Math.floor((inner - (cols - 1) * colGap) / cols)));
    const boxes = new Map<string, Box>();
    independent.forEach((node, index) => {
      const row = Math.floor(index / cols);
      const col = index % cols;
      boxes.set(node.id, {
        left: padding + col * (boxWidth + colGap),
        top: padding + row * (nodeHeight + rowGap),
        width: boxWidth,
        height: nodeHeight,
      });
    });
    grid = {
      width: 2 * padding + cols * boxWidth + (cols - 1) * colGap,
      height: 2 * padding + rowCount * nodeHeight + (rowCount - 1) * rowGap,
      boxes,
      segments: [],
    };
  }

  if (dag && !grid) return dag;
  if (grid && !dag) return grid;

  const totalWidth = Math.max(dag!.width, grid!.width);
  const dagShiftX = Math.round((totalWidth - dag!.width) / 2);
  const gridShiftX = Math.round((totalWidth - grid!.width) / 2);
  const gridShiftY = dag!.height - 2 * padding + rowGap;
  const boxes = new Map<string, Box>();
  for (const [id, box] of dag!.boxes) boxes.set(id, { ...box, left: box.left + dagShiftX });
  for (const [id, box] of grid!.boxes) boxes.set(id, { ...box, left: box.left + gridShiftX, top: box.top + gridShiftY });
  const segments = dag!.segments.map((segment) => ({ ...segment, left: segment.left + dagShiftX }));
  return { width: totalWidth, height: gridShiftY + grid!.height, boxes, segments };
}
