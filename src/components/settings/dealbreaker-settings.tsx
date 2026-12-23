"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { normalizeDealbreakerTag } from "@/shared/lib/dealbreakers";
import { useSettingsStore } from "@/shared/store/settings-store";

export function DealbreakerSettings({ ready }: { ready: boolean }) {
  const { tags, mode } = useSettingsStore((s) => s.dealbreakerBlacklist);
  const update = useSettingsStore((s) => s.setDealbreakerBlacklist);
  const [value, setValue] = useState("");
  const section = useRef<HTMLFieldSetElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!ready || typeof window === "undefined" || window.location.hash !== "#tema-dihindari") return;
    // The router can scroll before the fieldset is enabled. Focus the group without opening a mobile keyboard.
    const target = section.current;
    if (!target || target.contains(document.activeElement)) return;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center" });
  }, [ready]);
  const tag = normalizeDealbreakerTag(value);
  const duplicate = tags.includes(tag);
  const enabled = Boolean(tag.trim()) && tag.length <= 64 && !duplicate;

  return (
    <fieldset ref={section} id="tema-dihindari" tabIndex={-1} disabled={!ready}
      className="min-w-0 scroll-mt-24 space-y-3 p-3 focus-visible:outline-2 focus-visible:outline-accent">
      <legend className="pt-3 text-sm font-bold text-text-primary">Tema yang dihindari</legend>
      <p className="text-sm text-text-secondary" id="tema-description">
        Sembunyikan atau buramkan komik dengan tag ini di Jelajah dan Cari. Pengaturan berlaku di perangkat ini.
      </p>
      <div role="group" aria-label="Tampilan tema yang dihindari" className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" selected={mode === "hide"}
          onClick={() => update({ tags, mode: "hide" })}>Sembunyikan</Button>
        <Button type="button" variant="outline" size="sm" selected={mode === "blur"}
          onClick={() => update({ tags, mode: "blur" })}>Buramkan</Button>
      </div>
      <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (!enabled) return;
        update({ tags: [...tags, tag], mode });
        setValue("");
        input.current?.focus();
      }}>
        <input ref={input} aria-label="Tema yang dihindari" aria-describedby="tema-description"
          className="ink-input-wrap min-w-0 flex-1 text-base focus-visible:outline-2 focus-visible:outline-accent"
          maxLength={64} value={value} onChange={(event) => setValue(event.target.value)}
          placeholder="Misalnya, harem" />
        <Button type="submit" variant="secondary" disabled={!enabled}>Tambah</Button>
      </form>
      {duplicate && <p role="status" className="text-xs text-text-secondary">Tema ini sudah ditambahkan.</p>}
      {tags.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {tags.map((item) => (
            <li key={item} className="min-w-0">
              <Button type="button" size="sm" variant="outline" aria-label={"Hapus tema " + item}
                className="h-auto max-w-full whitespace-normal wrap-anywhere" onClick={() => {
                  update({ tags: tags.filter((t) => t !== item), mode });
                  input.current?.focus();
                }}>
                {item} <X aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
