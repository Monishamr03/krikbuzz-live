import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import Ask from "./Ask";

it("offers match-specific suggestions and a labelled guest question field",()=>{
  const opening=renderToStaticMarkup(<Ask chasing={false}/>);
  expect(opening).toContain("Current run rate?");
  expect(opening).toContain('aria-label="Question about this match"');
  expect(opening).toContain('role="status"');
  expect(opening).toContain('disabled=""');
  const chase=renderToStaticMarkup(<Ask chasing/>);
  expect(chase).toContain("Runs needed to win?");
});
