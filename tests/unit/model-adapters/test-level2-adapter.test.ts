import { describe, it, expect } from "vitest";
import { ModelAdapterLevel2Base, CrudOutputHandler, type CRUDResult, type CRUDSchemas, type JsonPromptOptions, type ParseStructuredOutputOptions, type ValidateOutputOptions } from "../../../src/model-adapters/level2.js";
describe("Model Adapter Level 2 - Structured Output", () => {
  it("exposes the base adapter class", () => { expect(ModelAdapterLevel2Base).toBeDefined(); });
  it("normalizes successful create output", () => { expect(CrudOutputHandler.handleCreate<{name:string}>({success:true,data:{name:"test"}})).toEqual({success:true,data:{name:"test"},changed:true,error:undefined}); });
  it("returns a failed create result", () => { const r=CrudOutputHandler.handleCreate<{name:string}>({success:false,error:"Create failed"}); expect(r.success).toBe(false); expect(r.data).toBeNull(); expect(r.error).toBe("Create failed"); });
  it("handles read output without marking data as changed", () => { const r=CrudOutputHandler.handleRead<{name:string}>({success:true,data:{name:"test"}}); expect(r.success).toBe(true); expect(r.data).toEqual({name:"test"}); expect(r.changed).toBe(false); });
  it("handles failed read output", () => { const r=CrudOutputHandler.handleRead<{name:string}>({success:false}); expect(r.success).toBe(false); expect(r.data).toBeNull(); });
  it("preserves update changed state", () => { const r=CrudOutputHandler.handleUpdate<{name:string}>({success:true,data:{name:"updated"},changed:false}); expect(r.success).toBe(true); expect(r.changed).toBe(false); });
  it("handles delete output", () => { const r=CrudOutputHandler.handleDelete<{name:string}>({success:true,data:{name:"deleted"}}); expect(r.success).toBe(true); expect(r.changed).toBe(true); });
  it("supports JSON prompt and validation option shapes", () => { const p:JsonPromptOptions={action:"read file",context:"safe read"}; const q:ParseStructuredOutputOptions={output:'{"ok":true}',schema:{type:"object"}}; const v:ValidateOutputOptions={output:{ok:true},schema:{type:"object"}}; expect(p.action).toBe("read file"); expect(q.output).toContain("ok"); expect(v.output.ok).toBe(true); });
  it("keeps CRUD result and schema generic types coherent", () => { const r:CRUDResult<{id:string}>={success:true,data:{id:"1"},changed:false}; const s:CRUDSchemas<{id:string}>={create:{success:true,data:{id:"1"}},read:{success:true,data:{id:"1"}},update:{success:true,data:{id:"1"},changed:true},delete:{success:true,data:{id:"1"}}}; expect(r.data?.id).toBe("1"); expect(s.update.changed).toBe(true); });
});
