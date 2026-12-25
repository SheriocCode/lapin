// Type the in-process review interface. The stdio adapter also exposes MCP discovery and planning.
export function consultationTools(
  request: { type:'review'; context:Record<string,unknown> },
  submitted: ()=>boolean,
  submit: (proposal:{comment:string; changes:unknown[]})=>void,
): {
  list: {name:string; description:string; inputSchema:Record<string,unknown>}[]
  respond(method:'tools/call',params:{name:string; arguments:unknown}): {
    isError:boolean; content:{type:'text'; text:string}[]
  }
}
