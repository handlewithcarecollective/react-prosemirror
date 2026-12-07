import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// Without this, every render leaks into the next test in the same file.
afterEach(() => {
  cleanup();
});
