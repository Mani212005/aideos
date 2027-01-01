/**
 * File Description: Edit the defaults for new films without leaving Settings.
 * Inputs and outputs: Local brands, a draft and a logo file to a revision-checked save.
 * Used by: StudioSettings.tsx.
 */
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ImagePlus, Plus } from "lucide-react";
import { ask, send } from "../../state/ask";
import { VOICE_GROUPS } from "../../state/voiceCatalog";
import { Button, Input, Select, Textarea } from "../ui";
import { BrandSpread } from "./BrandSpread";
import { bookDraft, bookUpdate, logoPath, platforms, type Draft, type SavedBrand } from "./brandDraft";
import "./brandBook.css";

const voices = VOICE_GROUPS.flatMap(group => group.voices).filter(v => v.id.startsWith("kokoro-"));
const message = (error: unknown) => error instanceof Error ? error.message : "Could not save this brand.";

export function BrandBook({ onBack }: { onBack: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [brands, setBrands] = useState<SavedBrand[]>([]);
  const [saved, setSaved] = useState<SavedBrand>();
  const [draft, setDraft] = useState(bookDraft);
  const [file, setFile] = useState<File>();
  const [status, setStatus] = useState<"loading" | "failed" | "ready" | "saving" | "saved">("loading");
  const [error, setError] = useState("");
  const [broken, setBroken] = useState(false);
  const dirty = Boolean(file) || JSON.stringify(draft) !== JSON.stringify(bookDraft(saved));
  const saving = status === "saving";

  useEffect(() => {
    const sheet = dialog.current!;
    sheet.showModal();
    const controller = new AbortController();
    send<{ brands: SavedBrand[]; broken: string[] }>("/api/brands", { signal: controller.signal })
      .then(data => {
        setBrands(data.brands);
        setBroken(data.broken.length > 0);
        setSaved(data.brands[0]);
        setDraft(bookDraft(data.brands[0]));
        setStatus("ready");
      })
      .catch(err => {
        if (controller.signal.aborted) return;
        setError(message(err));
        setStatus("failed");
      });
    return () => { controller.abort(); sheet.close(); };
  }, []);

  useEffect(() => {
    if (!draft.logo.startsWith("blob:")) return;
    return () => URL.revokeObjectURL(draft.logo);
  }, [draft.logo]);

  function change(patch: Partial<Draft>) {
    setDraft(current => ({ ...current, ...patch }));
    setStatus("ready");
    setError("");
  }

  function chooseLogo(next?: File) {
    if (next && (!["image/png", "image/webp", "image/svg+xml"].includes(next.type) || next.size > 2 * 1024 * 1024)) {
      setError("Choose a PNG, WebP or simple SVG up to 2 MB.");
      return;
    }
    setFile(next);
    change({ logo: next ? URL.createObjectURL(next) : "" });
  }

  function mayLeave() {
    return !saving && (!dirty || window.confirm("Discard unsaved changes to this brand?"));
  }

  function select(brand?: SavedBrand) {
    if (!mayLeave()) return;
    setSaved(brand);
    setFile(undefined);
    change(bookDraft(brand));
    dialog.current?.scrollTo(0, 0);
    dialog.current?.querySelector<HTMLInputElement>(".bb-name")?.focus();
  }

  function remember(brand: SavedBrand) {
    setSaved(brand);
    setBrands(list => [...list.filter(item => item.slug !== brand.slug), brand]);
    window.dispatchEvent(new Event("studio-brands-changed"));
  }

  async function save() {
    if (!dirty || saving) return;
    setStatus("saving");
    setError("");
    let partial = false;
    try {
      let brand = await ask<SavedBrand>("/api/brands", saved ? "PUT" : "POST", bookUpdate(draft, saved));
      if (file) {
        partial = true;
        remember(brand);
        brand = await send<SavedBrand>(logoPath(brand.slug), {
          method: "POST", body: file, headers: { "If-Match": brand.revision },
        });
      }
      remember(brand);
      setFile(undefined);
      setDraft(bookDraft(brand));
      setStatus("saved");
    } catch (err) {
      setStatus("ready");
      setError(partial ? "Brand saved without the new logo. " + message(err) : message(err));
    }
  }

  const { name, logo, handles, voice } = draft;
  return (
    <dialog ref={dialog} className="bb-dialog" aria-label="Brand book"
      onCancel={event => { event.preventDefault(); if (mayLeave()) onBack(); }}>
      <form className="bb" onSubmit={event => { event.preventDefault(); void save(); }}>
        <header>
          <Button tone="ghost" className="-ml-3" disabled={saving} onClick={() => { if (mayLeave()) onBack(); }}>
            <ArrowLeft size={15} aria-hidden /> Back to Settings
          </Button>
          <div className="bb-actions">
            {brands.length > 0 && <>
              <Select aria-label="Choose brand" disabled={saving} value={saved?.slug ?? ""}
                onChange={event => select(brands.find(b => b.slug === event.target.value))}>
                {!saved && <option value="">New brand</option>}
                {brands.map(b => <option key={b.slug} value={b.slug}>{b.displayName}</option>)}
              </Select>
              {saved && <Button disabled={saving} onClick={() => select()}><Plus size={14} aria-hidden /> New brand</Button>}
            </>}
            {status !== "failed" && status !== "loading" &&
              <Button type="submit" tone="primary" disabled={!dirty || saving}>
                {saving ? "Saving..." : saved ? "Save changes" : "Save brand"}
              </Button>}
          </div>
          {error && <p role="alert" className="text-danger">{error}</p>}
          {status === "saved" && <p role="status">Saved for new films.</p>}
        </header>
        <div className="bb-title">
          <h1>Brand book</h1>
          <p>Choose the channel when you start a film. Earlier films stay as they are.</p>
          {broken && <p role="alert">Some brands could not be read. Their files are unchanged.</p>}
        </div>
        {status === "loading" && <p role="status">Opening your brands...</p>}
        {status !== "loading" && status !== "failed" && <fieldset disabled={saving}>
          <section className="bb-mast">
            <button type="button" className="bb-logo" aria-label="Choose a logo" onClick={() => picker.current?.click()}
              onDragOver={event => event.preventDefault()}
              onDrop={event => {
                event.preventDefault();
                const dropped = event.dataTransfer.files[0];
                if (!saving && dropped) chooseLogo(dropped);
              }}>
              {logo ? <img src={logo} alt="Brand logo" /> : <><ImagePlus size={23} aria-hidden />Drop logo</>}
            </button>
            <input ref={picker} type="file" hidden accept="image/png,image/webp,image/svg+xml"
              onChange={event => { if (event.target.files?.length) chooseLogo(event.target.files[0]); event.target.value = ""; }} />
            <div>
              <input className="bb-name" required aria-label="Brand name" placeholder="Brand name" maxLength={80}
                value={name} onChange={event => change({ name: event.target.value })} />
              <input title="End card headline" className="bb-headline" aria-label="End card headline" placeholder="End card headline" maxLength={40}
                value={draft.headline} onChange={event => change({ headline: event.target.value })} />
              <div className="bb-actions">
                <input aria-label="End card handle" title="End card handle" className="bb-handle" maxLength={80} placeholder="@handle"
                  value={draft.handle} onChange={event => change({ handle: event.target.value })} />
                <Button size="xs" onClick={() => picker.current?.click()}>Choose logo file</Button>
                {logo && <Button size="xs" tone="ghost" onClick={() => chooseLogo()}>Remove logo</Button>}
              </div>
            </div>
          </section>
          <BrandSpread draft={draft} saved={saved} change={change} />
          <div className="bb-columns">
            <section>
              <h2>Voice &amp; words</h2>
              <label>Computer voice
                <Select value={voice} onChange={event => change({ voice: event.target.value })}>
                  <option value="">Studio default</option>
                  {voice && !voices.some(v => v.id === voice) && <option value={voice}>Current voice</option>}
                  {voices.map(v => <option key={v.id} value={v.id}>{v.name.split(": ")[1].split(" (")[0]}</option>)}
                </Select>
              </label>
              <label>Spoken closing line
                <Input value={draft.spokenLine} maxLength={120} placeholder="Leave blank for silence"
                  onChange={event => change({ spokenLine: event.target.value })} />
              </label>
              <p>Writing guides for the team. One word or phrase per line.</p>
              <div className="bb-pair">
                <label>Use<Textarea rows={4} value={draft.use} onChange={event => change({ use: event.target.value })} /></label>
                <label>Avoid<Textarea rows={4} value={draft.avoid} onChange={event => change({ avoid: event.target.value })} /></label>
              </div>
            </section>
            <section>
              <h2>Accounts &amp; links</h2>
              <div className="bb-pair">
                <label>End card label<Input value={draft.label} maxLength={40} placeholder={name || "Brand name"}
                  onChange={event => change({ label: event.target.value })} /></label>
                {platforms.map(platform => {
                  const key = platform.toLowerCase();
                  return <label key={key}>{platform}<Input value={handles[key] ?? ""} maxLength={80} placeholder="@handle"
                    onChange={event => change({
                      handles: { ...handles, [key]: event.target.value },
                      ...(key === "youtube" && draft.handle === handles.youtube ? { handle: event.target.value } : {}),
                    })} /></label>;
                })}
              </div>
              <label>Links for the team, one per line
                <Textarea rows={2} placeholder="https://" value={draft.links} onChange={event => change({ links: event.target.value })} />
              </label>
            </section>
          </div>
        </fieldset>}
      </form>
    </dialog>
  );
}
