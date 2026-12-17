/**
 * @jest-environment node
 *
 * Resizing a leg next to an elbow adds a transition between the elbow and the
 * resized leg. The transition has to start at the elbow's face, not at the
 * corner, and the room check has to count the elbow's take-off as well as the
 * transition, or the resized duct is drawn inside the elbow and a leg that is
 * really too short passes.
 */
import { DEFAULT_SETTINGS, commandSchema, executeCommand, fittingBody, straightPiece, withUpgradePolicy, type ModelState, type RunFitting, type RunSegment } from "@permitzip/bim-kernel";

const FT = 304.8;
const IN = 25.4;
const TRUNK = { shape: "round", diameter: 10 * IN } as const;
const SA = { id: "sys-sa", kind: "supply_air", name: "SA-1" } as const;
const EMPTY: ModelState = { modelId: "elbow-face", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function apply(model: ModelState, command: unknown): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.model;
}

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

describe("a transition added next to an elbow", () => {
  it("starts at the elbow's face and keeps the resized leg out of the elbow", () => {
    let model = apply(EMPTY, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    model = apply(model, {
      type: "route_run", idPrefix: "R", levelId: "lvl-1", domain: "duct", size: TRUNK, elevationMm: 10 * FT, system: SA,
      points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 20 * FT }],
    });
    model = apply(model, { type: "resize_stretch", idPrefix: "rs", segmentIds: ["R-s2"], size: { shape: "round", diameter: 8 * IN } });

    const elbow = Object.values(model.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "elbow");
    const transition = Object.values(model.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "transition");
    expect(elbow && transition).toBeTruthy();
    if (!elbow || !transition) return;

    // How far the elbow reaches along the resized leg, measured by the kernel itself.
    const elbowPort = elbow.ports.find((p) => p.link?.elementId === transition.id)!;
    const elbowReach = fittingBody(model.elements, elbow).takeoffs[elbowPort.id] ?? 0;
    expect(elbowReach).toBeGreaterThan(300);

    // The transition's body starts at that face, not at the corner.
    const transitionNear = transition.ports.find((p) => p.link?.elementId === elbow.id)!;
    const transitionFar = transition.ports.find((p) => p.id !== transitionNear.id)!;
    const corner = { x: 20 * FT, y: 0 };
    const transitionBody = fittingBody(model.elements, transition);
    expect(dist(transitionBody.faces[transitionNear.id]!.center, corner)).toBeCloseTo(elbowReach, 3);

    // The resized leg is cut back by the elbow's reach plus the transition, so none of it is inside the elbow.
    const leg = model.elements["R-s2"] as RunSegment;
    const piece = straightPiece(model.elements, leg);
    const farTakeoff = transitionBody.takeoffs[transitionFar.id] ?? 0;
    // The far side of the transition carries the elbow's reach plus the transition's own length.
    expect(farTakeoff).toBeCloseTo(elbowReach + transitionBody.lengthMm, 3);
    expect(piece.cutStart).toBeCloseTo(farTakeoff, 3);
    expect(dist(piece.start, corner)).toBeGreaterThan(elbowReach + transitionBody.lengthMm - 1);
  });

});

describe("what the offset must not change", () => {
  it("keeps a transition between two pieces of duct where its ports are", () => {
    let model = apply(EMPTY, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    model = apply(model, {
      type: "route_run", idPrefix: "R", levelId: "lvl-1", domain: "duct", size: TRUNK, elevationMm: 10 * FT, system: SA,
      points: [{ x: 0, y: 0 }, { x: 30 * FT, y: 0 }],
    });
    model = apply(model, {
      type: "route_run", idPrefix: "S", levelId: "lvl-1", domain: "duct", size: { shape: "round", diameter: 8 * IN }, elevationMm: 10 * FT, system: SA,
      points: [{ x: 60 * FT, y: 0 }], from: { kind: "run_end", elementId: "R-s1", port: "end" },
    });
    const transition = Object.values(model.elements).find((e): e is RunFitting => e.kind === "run_fitting" && e.fittingType === "transition")!;
    const body = fittingBody(model.elements, transition);
    // No fitting behind it, so the body starts on its own port: the near face sits on the node
    // and the far take-off is the transition's own length, with nothing added for a neighbour.
    const near = transition.ports.find((p) => p.id === "a")!;
    const far = transition.ports.find((p) => p.id === "b")!;
    expect(dist(body.faces[near.id]!.center, near.position)).toBeLessThan(1e-6);
    expect(body.takeoffs[far.id]).toBeCloseTo(body.lengthMm, 6);
  });

  it("keeps every linked pair of ports on the same point after the resize", () => {
    let model = apply(EMPTY, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    model = apply(model, {
      type: "route_run", idPrefix: "R", levelId: "lvl-1", domain: "duct", size: TRUNK, elevationMm: 10 * FT, system: SA,
      points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 20 * FT }],
    });
    model = apply(model, { type: "resize_stretch", idPrefix: "rs", segmentIds: ["R-s2"], size: { shape: "round", diameter: 8 * IN } });
    let checked = 0;
    for (const element of Object.values(model.elements)) {
      if (element.kind !== "run_fitting") continue;
      for (const port of element.ports) {
        if (!port.link) continue;
        const other = model.elements[port.link.elementId];
        if (other?.kind !== "run_fitting") continue;
        const theirPort = other.ports.find((p) => p.id === port.link!.port);
        if (!theirPort) continue;
        expect(dist(port.position, theirPort.position)).toBeLessThan(1e-6);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(2);
  });

  it("refuses a leg too short for the elbow's reach and the transition together", () => {
    let model = apply(EMPTY, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    model = apply(model, {
      type: "route_run", idPrefix: "R", levelId: "lvl-1", domain: "duct", size: TRUNK, elevationMm: 10 * FT, system: SA,
      points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }, { x: 20 * FT, y: 16 * IN }],
    });
    const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse({ type: "resize_stretch", idPrefix: "rs", segmentIds: ["R-s2"], size: { shape: "round", diameter: 8 * IN } })));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("min_straight_length");
    expect(result.error.message).toMatch(/doesn't fit|shortest straight piece/);
  });
});
