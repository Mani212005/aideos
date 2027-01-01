/**
 * File Description: Colour swatches, type specimen and the two live closing cards.
 * Inputs and outputs: Current book fields and a callback for colour and type changes.
 * Used by: BrandBook.tsx.
 */
import { brandPillInk } from "../../../../src/dl/brand";
import { BRAND_COLOURS } from "../../../../src/dl/tokens";
import { contrastRatio } from "../../../../src/dl/endCardLayout";
import { DELIVERY_CONFIG } from "../../../../src/dl/delivery";
import { TYPEFACES } from "../../../../src/dl/tokens";
import { Select } from "../ui";
import { cardLabel, type Draft, type SavedBrand } from "./brandDraft";

const swatches = [
  ["primary", "Backdrop"], ["accent", "Accent"], ["paper", "Paper"], ["ink", "Ink"],
] as const;

export function BrandSpread({ draft, saved, change }: {
  draft: Draft; saved?: SavedBrand; change: (patch: Partial<Draft>) => void;
}) {
  const { colours, heading, body, logo, handle } = draft;
  const paint = (key: keyof typeof colours) => /^#[a-f0-9]{6}$/i.test(colours[key]) ? colours[key] : BRAND_COLOURS[key];
  const [primary, accent, paper, ink] = swatches.map(([key]) => paint(key));
  const copy = { ...DELIVERY_CONFIG.endCard, ...saved?.brand.endCard };
  const pill = brandPillInk(accent, paper, ink);
  const font = (name: string) => TYPEFACES.some(face => face === name) ? `"${name}"` : "inherit";
  return <>
    <div className="bb-swatches">
      {swatches.map(([key, name]) => {
        const update = (value: string) => change({ colours: { ...colours, [key]: value } });
        return <div key={key} className="bb-chip">
          <div style={{ background: paint(key) }}>
            <input aria-label={name} type="color" value={paint(key)} onChange={event => update(event.target.value)} />
          </div>
          <label>{name}
            <input required aria-label={name + " hex"} maxLength={7} value={colours[key]} spellCheck={false}
              pattern="#[a-fA-F0-9]{6}" title="Use # and six digits or letters from A to F."
              onChange={event => update(event.target.value)} />
          </label>
        </div>;
      })}
    </div>
    {contrastRatio(paper, ink) < 4.5 && <p role="status" className="text-warn">Hard to read. Choose a darker ink or lighter paper.</p>}
    <div className="bb-spread">
      <section className="bb-type" aria-label="Type sample">
        <div style={{ background: paper, color: ink }}>
          <span style={{ fontFamily: font(heading) }}>Aa</span>
          <strong style={{ fontFamily: font(heading) }}>{draft.name || "Your brand"}</strong>
          <p style={{ fontFamily: font(body) }}>Why is the sky blue?</p>
        </div>
        <div className="bb-pair">
          {(["heading", "body"] as const).map(key => <label key={key}>{key === "heading" ? "Heading" : "Body"}
            <Select value={draft[key]} onChange={event => change({ [key]: event.target.value })}>
              {[...new Set([...TYPEFACES, draft[key]])].map(face => <option key={face}>{face}</option>)}
            </Select>
          </label>)}
        </div>
        <label>Picture style for new films
          <Select value={draft.look ?? ""} onChange={event => change({ look: event.target.value === "cinematic-3d" ? "cinematic-3d" : undefined })}>
            <option value="">Choose per film</option>
            <option value="cinematic-3d">Cinematic 3D (Mac with Metal)</option>
          </Select>
        </label>
      </section>
      <div className="bb-cards">
        {["Wide", "Tall"].map(shape => <figure key={shape} style={{ background: primary, fontFamily: font(body) }}>
          {logo && <img src={logo} alt="" />}
          <div style={{ background: paper, color: ink }}>
            <small>{cardLabel(draft)}</small>
            <strong style={{ fontFamily: font(heading) }}>{draft.headline.trim() || DELIVERY_CONFIG.endCard.headline}</strong>
            <div><b>{copy.like}</b><b style={{ background: accent, color: pill }}>{copy.subscribe}</b></div>
            {handle && <span>{handle}</span>}
          </div>
          <figcaption>{shape}</figcaption>
        </figure>)}
      </div>
    </div>
  </>;
}
