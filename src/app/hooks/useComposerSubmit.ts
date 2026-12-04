import { useCallback, useRef } from "react";
import type { ComposerSubmitParams } from "./composerSubmitAction";

export function useComposerSubmit(params: ComposerSubmitParams) {
  const paramsRef = useRef(params);
  paramsRef.current = params;
  return useCallback(async () => {
    const { executeComposerSubmit } = await import("./composerSubmitAction");
    return executeComposerSubmit(paramsRef.current);
  }, []);
}
