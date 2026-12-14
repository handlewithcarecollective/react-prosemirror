/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { ViewDesc, placeViewDesc, sortViewDescs } from "../viewdesc.js";

let getPosCalls = 0;

function fakeDesc(pos: { current: number }): ViewDesc {
  const desc = Object.create(ViewDesc.prototype) as ViewDesc;
  const dom = document.createElement("p");
  document.body.appendChild(dom);
  Object.assign(desc, {
    dom,
    getPos: () => {
      getPosCalls++;
      return pos.current;
    },
  });
  return desc;
}

function positions(list: ViewDesc[]) {
  return list.map((desc) => desc.getPos());
}

describe("placeViewDesc", () => {
  beforeEach(() => {
    getPosCalls = 0;
    document.body.innerHTML = "";
  });

  it("adds a desc that isn't in the list yet", () => {
    const list: ViewDesc[] = [];
    const desc = fakeDesc({ current: 0 });
    placeViewDesc(list, desc);
    expect(list).toEqual([desc]);
  });

  it("doesn't add a desc twice", () => {
    const list: ViewDesc[] = [];
    const desc = fakeDesc({ current: 0 });
    placeViewDesc(list, desc);
    placeViewDesc(list, desc);
    expect(list).toEqual([desc]);
  });

  it("doesn't scan the list for a desc it has never placed", () => {
    const list: ViewDesc[] = [];
    for (let pos = 0; pos < 100; pos += 10) {
      placeViewDesc(list, fakeDesc({ current: pos }));
    }
    const indexOf = jest.fn(list.indexOf.bind(list));
    list.indexOf = indexOf;
    placeViewDesc(list, fakeDesc({ current: 100 }));
    expect(indexOf).not.toHaveBeenCalled();
    expect(list).toHaveLength(11);
  });

  it("finds a desc whose siblings shifted it far from its last index", () => {
    const list: ViewDesc[] = [];
    const descs = [10, 20, 30].map((pos) => fakeDesc({ current: pos }));
    for (const desc of descs) placeViewDesc(list, desc);

    // Five new siblings go in before all of them, more than the hint
    // looks around.
    for (let pos = 0; pos < 5; pos++) {
      placeViewDesc(list, fakeDesc({ current: pos }));
    }
    placeViewDesc(list, descs[2]!);
    expect(positions(list)).toEqual([0, 1, 2, 3, 4, 10, 20, 30]);
  });

  it("inserts a new desc in its sorted place", () => {
    const list: ViewDesc[] = [];
    for (const pos of [0, 10, 30, 40]) {
      placeViewDesc(list, fakeDesc({ current: pos }));
    }
    placeViewDesc(list, fakeDesc({ current: 20 }));
    expect(positions(list)).toEqual([0, 10, 20, 30, 40]);
  });

  it("moves a desc whose position changed", () => {
    const list: ViewDesc[] = [];
    const moving = { current: 10 };
    const descs = [0, 10, 20, 30, 40].map((pos) =>
      pos === 10 ? fakeDesc(moving) : fakeDesc({ current: pos })
    );
    for (const desc of descs) placeViewDesc(list, desc);

    moving.current = 35;
    placeViewDesc(list, descs[1]!);
    expect(positions(list)).toEqual([0, 20, 30, 35, 40]);
  });

  it("only puts the given desc in order with its neighbors", () => {
    const list: ViewDesc[] = [];
    const pos = [0, 10, 20, 30, 40].map((current) => ({ current }));
    const descs = pos.map((p) => fakeDesc(p));
    for (const desc of descs) placeViewDesc(list, desc);

    // Reverse every desc, as if they'd been reordered without
    // rerendering, then place only one of them. Sorting the rest is left
    // to the parent's own sort of its children.
    pos.forEach((p, i) => (p.current = 40 - i * 10));
    placeViewDesc(list, descs[2]!);
    // 20 moved to the end, where it's in order with 0 before it.
    expect(positions(list)).toEqual([40, 30, 10, 0, 20]);
  });

  it("makes a number of comparisons that grows linearly with the list", () => {
    function comparisonsToMount(n: number) {
      const list: ViewDesc[] = [];
      const descs = Array.from({ length: n }, (_, i) =>
        fakeDesc({ current: i })
      );
      getPosCalls = 0;
      for (const desc of descs) {
        // Each node view places itself once when it's created and again
        // in its layout effect.
        placeViewDesc(list, desc);
        placeViewDesc(list, desc);
      }
      expect(positions(list)).toEqual(descs.map((_, i) => i));
      return getPosCalls - n;
    }

    const small = comparisonsToMount(1000);
    const large = comparisonsToMount(4000);
    // Linear growth gives a ratio of 4; quadratic growth would give 16.
    expect(large / small).toBeLessThan(5);
  });

  it("agrees with sortViewDescs on a shuffled insertion order", () => {
    const list: ViewDesc[] = [];
    const order = [7, 2, 9, 0, 4, 1, 8, 3, 6, 5];
    for (const pos of order) placeViewDesc(list, fakeDesc({ current: pos }));
    const sorted = [...list].sort(sortViewDescs);
    expect(list).toEqual(sorted);
  });
});
