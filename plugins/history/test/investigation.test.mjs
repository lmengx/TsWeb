import test from "node:test";
import assert from "node:assert/strict";
import { reportArea, landmarkAreas, padArea } from "../ui/investigation.js";

test("area adjustments stop at the world boundary and never invert a narrow selection", () => {
  const original = { x: 3, y: 38, width: 11, height: 12 };
  assert.deepEqual(padArea(original, 5, 100, 50), { x: 0, y: 33, width: 19, height: 17 });
  const small = padArea(original, -5, 100, 50);
  assert.deepEqual(small, { x: 8, y: 43, width: 1, height: 2 });
  assert.equal(padArea(small, -5, 100, 50), null);
  assert.deepEqual(original, { x: 3, y: 38, width: 11, height: 12 });
});

test("coordinate search clips point neighborhoods, never an exact rectangle", () => {
  const parse = text => reportArea(text, 1750, 1000);
  assert.deepEqual(parse("X：700 Y：220"), {x:690,y:210,width:21,height:21});
  assert.deepEqual(parse("0，0"), {x:0,y:0,width:11,height:11});
  assert.deepEqual(parse("1749 999"), {x:1739,y:989,width:11,height:11});
  assert.deepEqual(parse("1599, 223, 72, 47"), {x:1599,y:223,width:72,height:47});
  for (const text of ["", "12", "-1,20", "50.2,3", "1750,999", "10,10,0,8", "1749 900 2 2", "0,0,100,1001", "2,,3"])
    assert.equal(parse(text), null, text);
});
test("item locations prioritize removed landmarks, merge nearby roof sections and clamp world edges", () => {
  const sites=landmarkAreas([
    {x:0,y:0,right:15,bottom:5,current:30,history:0},
    {x:120,y:110,right:128,bottom:115,current:0,history:45},
    {x:128,y:112,right:142,bottom:120,current:5,history:10},
  ],145,128);
  assert.equal(sites.length,2);
  assert.equal(sites[0].history,55);
  assert.equal(sites[0].current,5);
  assert.deepEqual(sites[0].bounds,{x:110,y:100,width:35,height:28});
  assert.equal(sites[1].bounds.x,0);
  assert.equal(sites[1].bounds.y,0);
});
