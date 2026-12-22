import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import Chat, { mergeRecent, sendChat } from "./Chat";
import type { Session } from "./auth";

const message = {id:"m",userId:"u",matchId:"demo",userName:"<script>",text:"<img onerror=alert(1)>",
  createdAt:"2026-12-22T00:00:00.000Z"};
const props = {messages:[message],merge:vi.fn(),retry:vi.fn(),history:"ready" as const};
afterEach(()=>vi.unstubAllGlobals());
it("escapes both name and content, with a guest login link",()=>{
  const html = renderToStaticMarkup(<Chat {...props} session={null} status="Live"/>);
  expect(html).toContain("&lt;img");
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain('href="#login"');
  expect(html).not.toContain("<input");
});
it.each(["Offline","Reconnecting"] as const)("disables sending while %s",status=>{
  const html = renderToStaticMarkup(<Chat {...props} messages={[]} session={{token:"t"} as Session} status={status}/>);
  expect(html).toContain(status);
  expect(html).toContain("No messages yet");
  expect(html).toContain("0/280");
  expect(html).toContain("<button disabled");
});
it("offers a retry on history failure",()=>{
  const html = renderToStaticMarkup(<Chat {...props} history="error" session={null} status="Live"/>);
  expect(html).toContain("Retry");
});
it("merges missed history with concurrent socket and POST receipts once, retaining 50",()=>{
  const history = Array.from({length:55},(_,i)=>({...message,id:String(i+10)}));
  const merged = mergeRecent([message,history[54]!],[...history,message]);
  expect(merged.map(m=>m.id)).toEqual([...history.slice(-49).map(m=>m.id),"m"]);
});
it("submits only trimmed text and the bearer header",async()=>{
  const fetch = vi.fn().mockResolvedValue(Response.json({message},{status:201}));
  vi.stubGlobal("fetch",fetch);
  expect(await sendChat("token"," shot ")).toEqual(message);
  expect(fetch.mock.calls[0]![1].body).toBe('{"text":"shot"}');
  expect(fetch.mock.calls[0]![1].headers.Authorization).toBe("Bearer token");
});
it.each([[422,"Respect others"],[429,"7 seconds"],[503,"Unavailable"]] as const)("explains %i",async(status,hint)=>{
  vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json({error:"Unavailable",reason:status===422?"Respect others":undefined},
    {status,headers:{"Retry-After":"7"}})));
  await expect(sendChat("token","shot")).rejects.toThrow(hint);
});
