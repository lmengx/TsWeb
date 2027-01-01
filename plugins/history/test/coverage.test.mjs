import test from "node:test";
import assert from "node:assert/strict";
import { partitionArea } from "../ui/area-preview.js";
import { outlinePath } from "../ui/outline.js";
import { visibleCoverage, pointAtlas, nearestPoint } from "../ui/coverage.js";
import { visibleView, canvasFrame } from "../../world-preview/ui/world/geometry.js";

test("dense coverage clips partial blocks and preserves holes at x/y boundaries", () => {
  const blocks = {};
  for (const [x,y] of [[61,63],[62,63],[63,63],[64,63],[66,63],[68,63],[65,64],[65,65]]) {
    const key = ((y>>6)<<16)|(x>>6);
    const data = blocks[key] ??= Buffer.alloc(512);
    data[(y&63)*8+((x&63)>>3)] |= 1<<(x&7);
  }
  const packed = Object.fromEntries(Object.entries(blocks).map(([k,v])=>[k,v.toString("base64")]));
  const cells = [];
  visibleCoverage(packed,{x:62,y:63,width:3,height:1},cells);
  assert.equal(outlinePath(cells), "M62 63H65V64H62Z", "no seam across a bitmap boundary");
  assert.equal(visibleCoverage(packed,{x:62.1,y:62.8,width:5.8,height:2.2}),
    "M62 63h2v1h-2ZM64 63h1v1h-1ZM66 63h1v1h-1ZM65 64h1v1h-1Z");
});

test("fractional map viewport and detail layer align at both corners after zoom", () => {
  const viewport = {width:928.9,height:796.6};
  for(const zoom of [0.52,4.5,20,31.18]){
    const view = visibleView({x:611.277734375,y:202.08515625,width:viewport.width/zoom,height:viewport.height/zoom},viewport);
    const box = canvasFrame(view,viewport);
    const [x,y,sx,sy] = box.transform.match(/-?[0-9.]+/g).map(Number);
    assert.equal(x,view.x);
    assert.equal(y,view.y);
    assert.equal(box.width,929);
    assert.equal(box.height,797);
    assert.ok(Math.abs(box.width*sx-view.width)<1e-8);
    assert.ok(Math.abs(box.height*sy-view.height)<1e-8);
  }
});

test("all point sizes conserve tile counts and a click lands inside the chosen group", () => {
  const marks = [{x:3,y:5,count:1},{x:7,y:4,count:9},{x:12,y:4,count:99},{x:127,y:71,count:500}];
  for(const size of [2,4,8,16,32,64]){
    const atlas = pointAtlas(marks,1,128,72,size);
    const groups = [...atlas.groups.values()];
    assert.equal(groups.reduce((s,p)=>s+p.count,0),609);
    for(const p of groups){
      assert.ok(p.cx>=p.x && p.cx<p.x+p.width && p.cy>=p.y && p.cy<p.y+p.height);
      assert.equal(nearestPoint(atlas,{x:p.cx,y:p.cy},10/size),p);
    }
    assert.equal(nearestPoint(atlas,{x:80,y:4},10/size),null);
  }
  assert.equal(pointAtlas(marks,1,128,72,8).groups.get(0).count,10);
  assert.equal(pointAtlas(marks,1,128,72,2).groups.size,4);
});

test("large area preview partitions cover all coarse marks without expanding the original bounds", () => {
  const parts = partitionArea({x:61,y:10,width:115,height:28}, [
    {x:56,y:8,count:516}, {x:64,y:8,count:42}, {x:168,y:32,count:125},
  ],8);
  assert.equal(parts.length,3);
  assert.equal(parts.reduce((n,p)=>n+p.count,0),683);
  assert.deepEqual(parts[0].bounds,{x:61,y:10,width:3,height:28});
  assert.deepEqual(parts[1].bounds,{x:128,y:10,width:48,height:28});
  assert.deepEqual(partitionArea({x:8,y:8,width:1,height:1},[{x:8,y:8,count:9000}]),[]);
});
