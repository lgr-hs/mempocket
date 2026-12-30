import { expect, it } from "vitest";
import { MemoryStore } from "../src/store.js";
import { localModel } from "../src/embeddings.js";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const input = { user_id:"a", text:"I like pizza" };
const model = { id:"fake", async encode(t:string) {
  return new Float32Array(t === "databases" ? [0,1] : [1,0]);
} };

it("indexes old rows once, preserves timestamps, isolates users and strips vectors", async () => {
  const dir = mkdtempSync(join(tmpdir(),"mp-"));
  const path = join(dir,"data.db");
  const old = new MemoryStore(path);
  const { memory } = await old.remember(input);
  old.close();
  const db = new MemoryStore(path, model);
  try {
    expect(await db.recall("a","food",10)).toHaveLength(0);
    expect(await db.recall("a","pizza",10)).toHaveLength(1);
    expect(await db.backfill()).toEqual({indexed:1,failed:0});
    expect(await db.backfill()).toEqual({indexed:0,failed:0});
    await db.remember({...input,user_id:"b"});
    const hits = await db.recall("a","food",10);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject(memory);
    expect(JSON.stringify(hits)).not.toContain("embedding");
    expect(readFileSync(db.exportToFile("a").file,"utf8")).not.toContain("embedding");
    expect(db.forget("a",{query:"food"})).toEqual([]);
    expect(db.deleteAll("a")).toBe(1);
    expect(await db.recall("a","food",10)).toEqual([]);
    expect(await db.recall("b","food",10)).toHaveLength(1);
  } finally { db.close(); rmSync(dir,{recursive:true,force:true}); }
});

it("reuses vectors and does not duplicate concurrent saves",async()=>{
  let calls = 0;
  const db = new MemoryStore(":memory:",{...model, async encode(t){ calls++; return model.encode(t); }});
  const writes = await Promise.all([db.remember(input),db.remember(input)]);
  expect(writes.filter(x=>x.created)).toHaveLength(1);
  const before = calls;
  await db.remember({...input,tags:["meal"]});
  expect(calls).toBe(before);
  db.close();
});

it("keeps saves and keyword recall working on model failure", async()=>{
  const db = new MemoryStore(":memory:",{id:"broken",async encode(){throw Error();}});
  await db.remember(input);
  expect(await db.recall("a","pizza",1)).toHaveLength(1);
  expect(await db.backfill()).toEqual({indexed:0,failed:1});
  db.close();
});

it.runIf(process.env.TEST_MODEL_DIR)("runs real MiniLM offline",async()=>{
  const db = new MemoryStore(":memory:",localModel(process.env.TEST_MODEL_DIR!));
  await db.remember(input);
  await db.remember({...input,text:"deploy databases"});
  expect((await db.recall("a","food",5)).map(m=>m.text)).toEqual([input.text]);
  db.close();
});
