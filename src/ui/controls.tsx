// Controles comunes de los ajustes: interruptor y deslizador.

import type { ReactNode } from "react";
import { pipeline, type PipelineState } from "../tracking/pipeline";
import type { Settings } from "../tracking/settings";

export function Toggle({ k, s, children }: { k: keyof Settings; s: PipelineState; children: ReactNode }) {
  return (
    <label className="toggle">
      <input
        type="checkbox"
        checked={Boolean(s.settings[k])}
        onChange={(e) => pipeline.setSetting(k, e.target.checked as never)}
      />
      <span className="switch" aria-hidden />
      <span>{children}</span>
    </label>
  );
}

export function Slider(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  ends: [string, string];
  onChange: (v: number) => void;
}) {
  return (
    <label className="slider">
      <span>
        {props.label} <output>{props.format(props.value)}</output>
      </span>
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
      <small className="range-ends">
        <span>{props.ends[0]}</span>
        <span>{props.ends[1]}</span>
      </small>
    </label>
  );
}
