/* Clasificación única de estatus del banco y de tipologías de llamada.
   Toda pantalla, reporte y presentación usa estas funciones: una sola definición por cifra. */
import { getCampaign, type CampaignCode } from "./campaigns";
import { matchKey } from "./text";

/** no_desembolsado (CDC, Extra): evaluada por el banco, pero no se desembolsó; va aparte del rechazo. */
export type SaleClass = "aprobado" | "rechazado" | "no_desembolsado" | "en_proceso";
export type CallClass = "venta" | "negativo" | "no_efectivo" | "no_contacto" | "sin_tipificar";

export const CALL_CLASSES: readonly CallClass[] = ["venta", "negativo", "no_efectivo", "no_contacto", "sin_tipificar"];

/** Clase de una venta según el estatus que reporta el banco en la sábana. */
export function classifySale(campaign: CampaignCode, rawStatus: unknown): SaleClass {
  const c = getCampaign(campaign);
  const key = matchKey(rawStatus);
  if (!key) return "en_proceso";
  if (c.approved.some((s) => matchKey(s) === key)) return "aprobado";
  if (c.rejected.some((s) => matchKey(s) === key)) return "rechazado";
  if (c.notDisbursed?.some((s) => matchKey(s) === key)) return "no_desembolsado";
  return clasePorPartes(campaign, rawStatus) ?? "en_proceso";
}

const sinTildes = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();

/** Clase por partes del estatus (approvedIf / rejectedIf de la campaña), o null si no aplica ninguna. */
export function clasePorPartes(campaign: CampaignCode, rawStatus: unknown): SaleClass | null {
  const c = getCampaign(campaign);
  const t = sinTildes(matchKey(rawStatus));
  if (!t) return null;
  if (c.pendingIf?.some((p) => t.includes(p))) return "en_proceso";
  if (c.rejectedIf?.some((p) => t.includes(p))) return "rechazado";
  if (c.approvedIf?.some((p) => t.includes(p))) return "aprobado";
  return null;
}

/** Categoría general que trae VICI, usada cuando la tipología no está homologada. */
const CATEGORY_FALLBACK: Record<string, CallClass> = {
  "CONTACTO EFECTIVO POSITIVO": "venta",
  "CONTACTO EFECTIVO NEGATIVO": "negativo",
  "CONTACTO NO EFECTIVO": "no_efectivo",
  "NO CONTACTO": "no_contacto",
  "SIN TIPIFICAR": "sin_tipificar",
  "SIN ASIGNAR A UN AGENTE": "sin_tipificar",
};

/** Índice campaña → tipología normalizada → clase. Se arma con las filas de tipologia_map. */
export type TipologiaIndex = Map<CampaignCode, Map<string, CallClass>>;

export function buildTipologiaIndex(rows: Iterable<readonly [CampaignCode, string, CallClass]>): TipologiaIndex {
  const idx: TipologiaIndex = new Map();
  for (const [campaign, tipologia, cls] of rows) {
    let m = idx.get(campaign);
    if (!m) idx.set(campaign, (m = new Map()));
    m.set(matchKey(tipologia), cls);
  }
  return idx;
}

/* Estatus (disposición) que el agente marca en VICI al colgar. Se usa solo cuando la llamada quedó sin tipificar:
   en campañas sin formulario de tipologías (por ejemplo DAVSEGU2, la de RENO-REPO) es el único resultado que queda. */
const VICI_STATUS: Record<string, CallClass> = {
  SALE: "venta",
  NI: "negativo", DNC: "negativo", CALLBK: "negativo", DEC: "negativo", NP: "negativo", XFER: "negativo",
  N: "no_contacto", NA: "no_contacto", A: "no_contacto", AA: "no_contacto", AM: "no_contacto", AL: "no_contacto",
  B: "no_contacto", AB: "no_contacto", DC: "no_contacto", ADC: "no_contacto", DROP: "no_contacto", PDROP: "no_contacto",
  DISMX: "no_contacto", WN: "no_contacto",
};

/**
 * Clase de una llamada: primero la tipología homologada de la campaña;
 * si no está, la categoría general de VICI; si tampoco, "sin_tipificar".
 * Si queda sin tipificar y trae el estatus de VICI, manda el estatus.
 */
export function classifyCall(index: TipologiaIndex, campaign: CampaignCode, tipologia: unknown, categoria: unknown, estadoVici?: unknown): CallClass {
  const hit = index.get(campaign)?.get(matchKey(tipologia));
  const cls = hit ?? CATEGORY_FALLBACK[matchKey(categoria)] ?? "sin_tipificar";
  if (cls !== "sin_tipificar") return cls;
  return VICI_STATUS[String(estadoVici ?? "").trim().toUpperCase()] ?? cls;
}

/**
 * ¿La llamada es contacto efectivo?
 * PENDIENTE DE CONFIRMAR CON CARLOS: la versión 1 tenía dos reglas distintas.
 *  - Contactabilidad general: venta + negativo + no_efectivo.
 *  - isContactoEfectivo:      venta + negativo.
 * Mientras se confirma, la regla vive en un solo lugar y es configurable.
 */
export type ContactRule = "con_no_efectivo" | "sin_no_efectivo";
export function isEffectiveContact(cls: CallClass, rule: ContactRule): boolean {
  if (cls === "venta" || cls === "negativo") return true;
  return rule === "con_no_efectivo" && cls === "no_efectivo";
}
