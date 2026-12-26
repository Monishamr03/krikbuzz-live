import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { PushAlertsView } from "./PushAlerts";

const noop = () => {};

it("renders Enable and Disable wicket alert controls cleanly", () => {
  expect(
    renderToStaticMarkup(<PushAlertsView state="ready" busy={false} message="" onEnable={noop} onDisable={noop} />),
  ).toContain("Enable Wicket Alerts");

  expect(
    renderToStaticMarkup(<PushAlertsView state="subscribed" busy={false} message="Wicket alerts enabled." onEnable={noop} onDisable={noop} />),
  ).toContain("Disable Wicket Alerts");
});

it("renders denied, unsupported, disabled, and signed-out states clearly", () => {
  expect(
    renderToStaticMarkup(<PushAlertsView state="denied" busy={false} message="" onEnable={noop} onDisable={noop} />),
  ).toContain("blocked in browser settings");
  expect(
    renderToStaticMarkup(<PushAlertsView state="unsupported" busy={false} message="" onEnable={noop} onDisable={noop} />),
  ).toContain("unsupported");
  expect(
    renderToStaticMarkup(<PushAlertsView state="disabled" busy={false} message="" onEnable={noop} onDisable={noop} />),
  ).toContain("unavailable");
  expect(
    renderToStaticMarkup(<PushAlertsView state="signed-out" busy={false} message="" onEnable={noop} onDisable={noop} />),
  ).toContain("Log in for wicket alerts");
});
