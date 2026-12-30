import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface Embedder {
  id: string;
  encode(text: string): Promise<Float32Array>;
}

// Isolate the optional, large runtime from the lightweight MCP installation.
export function localModel(folder: string): Embedder {
  const load = createRequire(resolve(folder, "package.json"));
  async function init() {
    const ort = load("onnxruntime-node");
    const { Tokenizer } = load("@huggingface/tokenizers");
    const file = (name: string) => load.resolve("@xcidos/genesis-memory-model/" + name);
    const tokenizer = new Tokenizer(JSON.parse(readFileSync(file("tokenizer.json"), "utf8")), {});
    const session = await ort.InferenceSession.create(file("onnx/model.onnx"), {
      intraOpNumThreads: 2, executionProviders: ["cpu"]
    });
    return async (text: string) => {
      const ids: number[] = tokenizer.encode(text).ids;
      if (ids.length > 256) ids.splice(255, ids.length - 256);
      const tensor = (values: number[]) =>
        new ort.Tensor("int64", BigInt64Array.from(values, BigInt), [1, ids.length]);
      const result = await session.run({
        input_ids: tensor(ids), attention_mask: tensor(ids.map(() => 1)),
        token_type_ids: tensor(ids.map(() => 0))
      });
      const data = result.last_hidden_state.data;
      if (data.length !== ids.length * 384) throw new Error("Unexpected model output");
      const pooled = new Float32Array(384);
      for (let i = 0; i < data.length; i++) pooled[i % 384] += data[i] / ids.length;
      return pooled;
    };
  }
  let ready: ReturnType<typeof init> | undefined;
  return {
    id: "minilm-l6-v2:genesis-0.1.0-alpha.1:mean256:v1",
    async encode(text) { return (await (ready ??= init()))(text); }
  };
}

export function cosine(a: Float32Array, blob: Buffer): number {
  if (blob.length !== a.length * 4) return 0;
  let dot = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) {
    const b = blob.readFloatLE(i * 4);
    dot += a[i] * b;
    x += a[i] ** 2;
    y += b ** 2;
  }
  const score = dot / Math.sqrt(x * y);
  return Number.isFinite(score) ? Math.min(1, score) : 0;
}
