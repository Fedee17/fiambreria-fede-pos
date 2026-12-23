import { useEffect, useEffectEvent } from "react";

const maxKeyGap = 55;
const scanPause = 130;
const minCodeLength = 6;
const maxCodeLength = 80;
const editable = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']";

export function useBarcodeReader({ enabled, searchRef, onRead }) {
  const read = useEffectEvent(onRead);

  useEffect(() => {
    if (!enabled) return;
    let burst;
    let timer;

    function reset() {
      window.clearTimeout(timer);
      burst = undefined;
    }

    function finish(enter) {
      const scan = burst;
      reset();
      if (!scan || scan.code.length < minCodeLength || scan.code.length > maxCodeLength) return;
      if (read(scan.code, { inSearch: scan.inSearch, quantity: scan.quantity }) || !scan.inSearch) enter?.preventDefault();
    }

    function collect(event) {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) {
        reset();
        return;
      }
      if (event.key === "Shift") return;
      const inSearch = event.target === searchRef.current;
      // In a ticket quantity the code lands on top of what was typed: remember it to put it back.
      const quantityId = event.target instanceof HTMLInputElement ? event.target.dataset.quantityId : undefined;
      if (!inSearch && !quantityId && event.target instanceof Element && event.target.closest(editable)) return reset();
      if (event.key === "Enter") return finish(event);
      if (!/^[0-9a-z_-]$/i.test(event.key)) return reset();
      if (!burst || event.timeStamp - burst.lastKey > maxKeyGap) {
        reset();
        if (inSearch && searchRef.current.value) return;
        burst = {
          code: "", inSearch, lastKey: 0,
          ...(quantityId && { quantity: { id: quantityId, text: event.target.value } }),
        };
      }
      if (burst.code.length <= maxCodeLength) burst.code += event.key;
      burst.lastKey = event.timeStamp;
      window.clearTimeout(timer);
      timer = window.setTimeout(finish, scanPause);
    }

    window.addEventListener("keydown", collect, true);
    window.addEventListener("focusin", reset);
    window.addEventListener("blur", reset);
    return () => {
      reset();
      window.removeEventListener("keydown", collect, true);
      window.removeEventListener("focusin", reset);
      window.removeEventListener("blur", reset);
    };
  }, [enabled, searchRef]);
}
