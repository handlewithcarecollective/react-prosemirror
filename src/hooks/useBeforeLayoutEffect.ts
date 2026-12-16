import * as React from "react";

type InsertionEffect = (
  ...args: Parameters<typeof React.useInsertionEffect>
) => void;

// In React 17, there is no useInsertionEffect,
// but there's ALSO no way to suspend a render,
// so it's safe to execute these effects _during_
// render (as they'll always be committed).
const useInsertionEffect: InsertionEffect =
  React.useInsertionEffect ??
  function (effect) {
    return effect();
  };

export function useBeforeLayoutEffect(
  ...args: Parameters<typeof React.useInsertionEffect>
): void {
  useInsertionEffect(...args);
}
