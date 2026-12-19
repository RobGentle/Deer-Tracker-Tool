// A synthetic Illinois-style hunt area: timber to the north, a crop field to the
// south, a fence row between two fields, a creek, a county road on the east
// edge with a parking lot, and a farmhouse in the southwest corner.

import type { BBox, LatLon } from "../src/model/grid";
import type { Feature } from "../src/data/osm";

export const BOX: BBox = { south: 39.99, west: -89.21, north: 40.01, east: -89.19 };

const rect = (s: number, w: number, n: number, e: number): LatLon[] => [
  [s, w],
  [s, e],
  [n, e],
  [n, w],
  [s, w],
];

export function sceneFeatures(): Feature[] {
  return [
    { kind: "wood", geom: "polygon", rings: [rect(40.0, -89.22, 40.02, -89.185)] },
    { kind: "farmland", geom: "polygon", rings: [rect(39.98, -89.22, 40.0, -89.2)] },
    { kind: "farmland", geom: "polygon", rings: [rect(39.98, -89.199, 40.0, -89.185)] },
    // Fence row between the two fields.
    { kind: "tree_row", geom: "line", rings: [[[39.98, -89.1995], [40.0, -89.1995]]] },
    { kind: "stream", geom: "line", rings: [[[40.02, -89.215], [40.005, -89.205], [39.98, -89.205]]] },
    { kind: "road_minor", geom: "line", rings: [[[39.98, -89.186], [40.02, -89.186]]] },
    { kind: "parking", geom: "point", rings: [[[40.004, -89.187]]] },
    { kind: "built", geom: "polygon", rings: [rect(39.9905, -89.2095, 39.9908, -89.2091)] },
  ];
}
