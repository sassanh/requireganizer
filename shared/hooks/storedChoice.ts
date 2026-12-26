import { useCallback, useState } from "react";

/**
 * A choice among `values` that this browser remembers under `key`, and what
 * makes it: the first of them until one is chosen. Where the browser keeps
 * nothing, the choice lasts only while what uses it shows.
 */
export function useStoredChoice<const Value extends string>(key: string, values: readonly [Value, ...Value[]]): [Value, (value: Value) => void] {
  const [chosen, setChosen] = useState<Value>(() => {
    try {
      const stored = window.localStorage.getItem(key);
      return values.find((value) => value === stored) ?? values[0];
    } catch {
      return values[0];
    }
  });
  const choose = useCallback(
    (value: Value) => {
      setChosen(value);
      try {
        window.localStorage.setItem(key, value);
      } catch {
        // Nothing is kept: the choice made still shows.
      }
    },
    [key],
  );
  return [chosen, choose];
}
