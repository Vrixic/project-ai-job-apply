import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { LandingPage } from "./landing-page.js";

beforeAll(() => vi.stubGlobal("React", React));
afterAll(() => vi.unstubAllGlobals());

it("calls signing up the same thing in all three places", () => {
  const markup = renderToStaticMarkup(<LandingPage authenticationFailed={false} />);
  const labels = [...markup.matchAll(/href="\/auth\/login\?screen_hint=signup">([^<]+)</gu)].map(
    (match) => match[1],
  );
  expect(labels).toEqual(["Create free account", "Create free account", "Create free account"]);
});
