import { devices } from "playwright";
import { defineConfig, mergeConfig } from "vitest/config";

import viteConfig from "./vite.config.js";

const specs = [
  "src/components/__tests__/ProseMirror.*.test.tsx",
  "src/components/__tests__/ProseMirror.test.tsx",
];

const mobileSpec = "src/components/__tests__/ProseMirror.mobile.test.tsx";
const compositionSpec =
  "src/components/__tests__/ProseMirror.composition.test.tsx";

type Instance = {
  browser: string;
  name: string;
  launch?: { args?: string[] };
  context?: Record<string, unknown>;
};

function browserProject({
  name,
  include = specs,
  exclude = [],
  instance,
}: {
  name: string;
  include?: string[];
  exclude?: string[];
  instance: Instance;
}) {
  return {
    extends: true,
    test: {
      name,
      include,
      exclude,
      browser: {
        enabled: true,
        provider: "playwright" as const,
        headless: true,
        instances: [instance],
      },
    },
  };
}

export default mergeConfig(
  viteConfig,
  defineConfig({
    appType: "custom",
    test: {
      setupFiles: ["./vitest.setup.ts"],
      projects: [
        browserProject({
          name: "chromium",
          exclude: [mobileSpec],
          instance: {
            browser: "chromium",
            name: "chromium-desktop",
            // The memory-leak spec counts WeakRefs, which needs window.gc.
            launch: { args: ["--js-flags=--expose-gc"] },
          },
        }),
        browserProject({
          name: "mobile",
          include: [mobileSpec],
          instance: {
            browser: "chromium",
            name: "pixel-7",
            context: devices["Pixel 7"],
          },
        }),
        // Composition drives the editor through CDP, which only Chromium
        // exposes, so neither of these can run it.
        browserProject({
          name: "firefox",
          exclude: [mobileSpec, compositionSpec],
          instance: { browser: "firefox", name: "firefox-desktop" },
        }),
        browserProject({
          name: "webkit",
          exclude: [mobileSpec, compositionSpec],
          instance: { browser: "webkit", name: "webkit-desktop" },
        }),
      ],
    },
  })
);
