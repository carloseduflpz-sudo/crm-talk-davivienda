/* Las 6 campañas Davivienda y todo lo que las diferencia.
   Regla de la versión 2: la lógica es una sola; lo que cambia entre campañas vive aquí,
   como configuración. Los valores salen de la versión 1 (upload.js, importers.js, app.js). */

export const CAMPAIGN_CODES = ["tdc", "extrafin", "cdc", "upin", "seguros", "domi"] as const;
export type CampaignCode = (typeof CAMPAIGN_CODES)[number];

/** Tipos de archivo que se cargan cada mes. */
export type UploadKind = "sabana" | "base" | "tipif" | "ventas";

export interface DatasetDef {
  /** Identificador estable, p. ej. "tdc:base:primeras". */
  id: string;
  kind: UploadKind;
  label: string;
  /** De dónde sale el archivo, para orientar a quien carga. */
  source: string;
  /** Bases: perfiles (campañas) de VICI donde se trabaja esta base. Las llamadas de ese perfil que vienen sin NIU
      se buscan por teléfono solo en esta base, y el cuadre muestra cada perfil con su base. */
  perfilesVici?: readonly string[];
  /** Bases con su propio consolidado de ventas (ver fuenteConsolidado): sus ventas son las de ese consolidado, sea el
      cliente que sea; las del consolidado general no le cuentan. */
  fuenteConsolidado?: "Base especial";
}

export interface CampaignDef {
  code: CampaignCode;
  name: string;
  shortName: string;
  /** Columna de la sábana del banco que trae el estatus de cada venta. */
  statusField: string;
  /** Estatus del banco que cuentan como venta aprobada. */
  approved: readonly string[];
  /** Estatus del banco que cuentan como rechazo. */
  rejected: readonly string[];
  /** Estatus que cuentan como evaluada no desembolsada (CDC, Extra): ni aprobada ni rechazo. */
  notDisbursed?: readonly string[];
  /**
   * Además de los estatus exactos: partes del estatus que lo hacen rechazo o aprobada (sin tildes, en mayúsculas).
   * Se revisa primero el rechazo. TDC: todo lo que ya pasó por PCBM es tarjeta aprobada (en emboso, en ruta,
   * devolución —también "Devolución Talk America"—, entregada…).
   */
  rejectedIf?: readonly string[];
  approvedIf?: readonly string[];
  /** Partes que dejan la venta en proceso aunque traiga otra de las de arriba. */
  pendingIf?: readonly string[];
  /** Subprocesos que la sábana separa en hojas distintas, si los hay. */
  processes?: readonly string[];
  datasets: readonly DatasetDef[];
}

const tipif = (code: CampaignCode): DatasetDef => ({ id: `${code}:tipif`, kind: "tipif", label: "Tipificaciones", source: "Llamadas VICI" });
/** Ventas reportadas al banco: el consolidado de ventas de cada campaña (procesadas por backoffice). */
const ventasCrm = (code: CampaignCode, source = "Consolidado de ventas reportadas al banco"): DatasetDef => ({ id: `${code}:ventas`, kind: "ventas", label: "Consolidado de ventas", source });

export const CAMPAIGNS: readonly CampaignDef[] = [
  {
    code: "tdc",
    name: "TDC · Tarjeta de Crédito",
    shortName: "TDC",
    statusField: "SUBETAPA",
    approved: ["ENTREGADA", "APROBADA"],
    rejected: ["RECHAZADA"],
    rejectedIf: ["RECHAZ"],
    approvedIf: ["APROBAD", "ENTREG", "DEVOLU", "DEVUELT", "RUTA", "EMBOZ", "EMBOS", "DISTRIBU"],
    datasets: [
      { id: "tdc:sabana", kind: "sabana", label: "Sábana", source: "Consolidado de ventas (Reporte TDC TALK General)" },
      { id: "tdc:base:primeras", kind: "base", label: "Base Primeras Cuentas", source: "Base BAU · Tarjeta nueva" },
      { id: "tdc:base:segundas", kind: "base", label: "Base Segundas Cuentas", source: "Base 2a TDC" },
      tipif("tdc"),
      ventasCrm("tdc"),
    ],
  },
  {
    code: "extrafin",
    name: "Extrafinanciamiento",
    shortName: "Extrafin",
    statusField: "Etapa",
    approved: ["ENTREGADA", "DESEMBOLSADO"],
    rejected: ["DEVOLUCION", "NO APLICA"],
    notDisbursed: ["NO DESEMBOLSADO"],
    processes: ["BASE", "ONLINE"],
    datasets: [
      { id: "extrafin:sabana", kind: "sabana", label: "Sábana", source: "Reporte de Extrafinanciamiento (Base + Extra Online)" },
      { id: "extrafin:base", kind: "base", label: "Base", source: "Base Extrafinanciamiento" },
      tipif("extrafin"),
      ventasCrm("extrafin"),
    ],
  },
  {
    code: "cdc",
    name: "Compra de Cartera",
    shortName: "CDC",
    statusField: "Status",
    approved: ["APLICADA"],
    rejected: ["NO APLICA"],
    notDisbursed: ["NO DESEMBOLSADO"],
    datasets: [
      { id: "cdc:sabana", kind: "sabana", label: "Sábana", source: "Reporte de CDC (hoja BASE)" },
      { id: "cdc:base:cdc", kind: "base", label: "Base CDC", source: "Base Compra de Cartera" },
      { id: "cdc:base:bienvenida", kind: "base", label: "Base Bienvenida", source: "Bienvenida" },
      tipif("cdc"),
      ventasCrm("cdc"),
    ],
  },
  {
    code: "upin",
    name: "UPIN · Upgrades e Incrementos",
    shortName: "UPIN",
    statusField: "Status",
    /* Aprobada = ya pasó PCBM, como en el RESUMEN del banco: aplicado, aprobado, devolución y las etapas de
       contrato y courier (NO SE HA GENERADO CONTRATO, EN PROCESO). Pendientes: PENDIENTE EVALUACIÓN y SIN RESOLUCION. */
    approved: ["APLICADO", "APROBADO", "DEVOLUCION", "NO SE HA GENERADO CONTRATO", "EN PROCESO"],
    rejected: ["RECHAZADO"],
    approvedIf: ["DEVOLU", "DEVUELT"],
    processes: ["INCREMENTO", "UPGRADE"],
    datasets: [
      { id: "upin:sabana", kind: "sabana", label: "Sábana", source: "Reporte de UPIN (Incrementos + Upgrades)" },
      { id: "upin:base", kind: "base", label: "Base", source: "Base Upgrade e Incrementos" },
      tipif("upin"),
      ventasCrm("upin"),
    ],
  },
  {
    code: "seguros",
    name: "Seguros · Todo Protegido",
    shortName: "Seguros",
    statusField: "Status",
    approved: ["ACTIVO"],
    rejected: ["CANCELADO POR SOLICITUD", "EN MORA"],
    datasets: [
      { id: "seguros:sabana", kind: "sabana", label: "Sábana", source: "Reporte de Seguros (hoja BASE)" },
      { id: "seguros:base", kind: "base", label: "Base", source: "Base Compras y Retiros Protegidos", perfilesVici: ["DAVSEGU"] },
      { id: "seguros:base:renorepo", kind: "base", label: "Base RENO-REPO", source: "Base complementaria RENO-REPO", perfilesVici: ["DAVSEGU2"], fuenteConsolidado: "Base especial" },
      tipif("seguros"),
      ventasCrm("seguros"),
    ],
  },
  {
    code: "domi",
    name: "Domiciliaciones",
    shortName: "DOMI",
    statusField: "Status",
    /* Todas las fallidas cuentan como fallidas (el rechazo de DOMI). Dentro, la columna RECUPERADAS de la sábana
       dice cuáles se recuperaron, cuáles siguen pendientes y cuáles son irrecuperables. */
    approved: ["EXITOSA"],
    rejected: ["FALLIDA", "FALLIDA RECUPERADA", "FALLIDA PENDIENTE", "FALLIDA IRRECUPERABLE"],
    rejectedIf: ["FALLID"],
    datasets: [
      { id: "domi:sabana", kind: "sabana", label: "Sábana", source: "Reporte de Domiciliaciones (hoja TALK AMERICAS)" },
      { id: "domi:base:domi", kind: "base", label: "Base Domiciliaciones", source: "Base Domiciliaciones" },
      { id: "domi:base:piloto", kind: "base", label: "Base Piloto", source: "Complementarios TALK · mes vencido" },
      tipif("domi"),
      ventasCrm("domi"),
    ],
  },
];

const BY_CODE = new Map(CAMPAIGNS.map((c) => [c.code, c]));

/** De qué consolidado vienen las ventas, por el nombre del archivo: el de la base especial (RENO-REPO) o el general.
    Al cargar uno, las ventas del otro que ya estaban cargadas se conservan. */
export function fuenteConsolidado(fileName: string): "Base especial" | "General" {
  return /BASE[\s_-]*ESPECIAL|RENO[\s_-]*REPO/i.test(fileName) ? "Base especial" : "General";
}

export function isCampaignCode(value: string): value is CampaignCode {
  return BY_CODE.has(value as CampaignCode);
}

export function getCampaign(code: CampaignCode): CampaignDef {
  const c = BY_CODE.get(code);
  if (!c) throw new Error(`Campaña desconocida: ${code}`);
  return c;
}

/** Todos los conjuntos de datos de todas las campañas, en orden. */
export const ALL_DATASETS: readonly (DatasetDef & { campaign: CampaignCode })[] = CAMPAIGNS.flatMap((c) =>
  c.datasets.map((d) => ({ ...d, campaign: c.code })),
);
