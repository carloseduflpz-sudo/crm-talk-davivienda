/* Carga masiva: un ZIP (o varios archivos sueltos) con tipificaciones, consolidados de ventas o sábanas de varios meses
   y campañas. Se reconoce cada archivo y cada campaña × mes queda como una carga normal (con versión y todo lo demás).
   - Tipificaciones y ventas: cada fila va al mes de su fecha.
   - Sábanas: cada archivo es la sábana de un mes y se guarda completa, con su cosecha (ver core/bulk.ts). */
import {
  CAMPAIGNS,
  chunkEnds,
  fuenteConsolidado,
  claveUnidad,
  compareSabanas,
  getCampaign,
  guessCampaign,
  isSheetFile,
  listZip,
  mesDeSabana,
  planBases,
  planBulk,
  planVentas,
  planSabanas,
  readZipEntry,
  rowMonth,
  rowsByMonth,
  summarizeSales,
  unitKey,
  type BulkKind,
  type BulkUnit,
  type SiExiste,
  type CampaignCode,
  type NormalizedRow,
  type ZipEntry,
} from "@crm/core";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CircleCheck, CloudUpload, FileArchive, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { Button, ErrorMessage } from "../components/form";
import { Card, PageHeader } from "../components/ui";
import { ApiError, api, baseOcupada, esperaReintento } from "../lib/api";
import { ExcelReader, ReadCancelled } from "../lib/excel";
import { monthFromName, monthLabel } from "../lib/xlsx";

const fmt = new Intl.NumberFormat("es-SV");
/** Más allá de esto conviene avisar por el límite diario del plan gratuito de Cloudflare. */
const FREE_DAILY_ROWS = 100_000;

/** Qué se carga: cada tipo con sus palabras para la pantalla. */
const TIPOS: Record<BulkKind, { label: string; filas: string; detalle: string }> = {
  tipif: { label: "Tipificaciones", filas: "llamadas", detalle: "cada llamada se guarda en el mes de su fecha" },
  ventas: { label: "Consolidados de ventas", filas: "ventas", detalle: "cada venta se guarda en el mes de su fecha de venta (solo los meses que ya tienen datos y el mes en curso)" },
  sabana: { label: "Sábanas", filas: "ventas", detalle: "cada archivo es la sábana de un mes y se guarda completa, con su cosecha" },
  base: { label: "Bases", filas: "registros", detalle: "cada archivo es una base de un mes (el mes sale del nombre del archivo)" },
};
const porArchivo = (k: BulkKind) => k === "sabana" || k === "base";
/** Mes en curso (AAAA-MM). */
const mesEnCurso = (() => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
})();
/** Los últimos 13 meses (para corregir el mes de una sábana aunque el archivo no traiga ventas de ese mes). */
const ultimosMeses = Array.from({ length: 13 }, (_, i) => {
  const d = new Date();
  d.setDate(15);
  d.setMonth(d.getMonth() - i);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
});
const esTipo = (v: string | null): v is BulkKind => v === "tipif" || v === "ventas" || v === "sabana" || v === "base";
const datasetLabel = (id: string) => CAMPAIGNS.flatMap((c) => c.datasets).find((d) => d.id === id)?.label ?? id;
const basesDe = (c: CampaignCode) => getCampaign(c).datasets.filter((d) => d.kind === "base");

/** De dónde sale cada archivo: de un ZIP o suelto. */
interface Fuente {
  path: string;
  name: string;
  zip?: File;
  entry?: ZipEntry;
  file?: File;
}

type FileStatus = "pendiente" | "leyendo" | "listo" | "otro-tipo" | "error" | "no-excel";
interface Row {
  entry: Fuente;
  campaign: CampaignCode | null;
  /** Sábanas y bases: mes del archivo (del nombre, de sus fechas o elegido). */
  month: string | null;
  /** Bases: qué base es (reconocida por sus columnas o elegida). Un libro con dos bases da dos filas. */
  dataset: string | null;
  status: FileStatus;
  byMonth: Record<string, number>;
  rows: number;
  dropped: number;
  sha: string;
  note: string;
  /** Sábanas: "Días transcurridos" de la hoja RESUMEN del banco. */
  dias?: number | null;
}
type UnitStatus = { state: "pendiente" | "guardando" | "listo" | "error" | "saltado"; done: number; message?: string };
type Phase = "idle" | "listing" | "listed" | "scanning" | "planned" | "uploading" | "done" | "stopped";

async function withRetry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const retryable = !(e instanceof ApiError) || (e.status >= 500 && e.data.code !== "limite_cloudflare");
      // Con la base ocupada se espera más y se intenta más veces (se libera en unos segundos).
      if (!retryable || i >= (baseOcupada(e) ? Math.max(tries, 6) : tries)) throw e;
      await new Promise((r) => setTimeout(r, esperaReintento(i, e)));
    }
  }
}

interface Lectura {
  rows: NormalizedRow[];
  sha: string;
  datasetId: string | null;
  dropped: number;
  error: string | null;
  /** Mes según el archivo (bases con fecha, p. ej. la piloto de DOMI). */
  mes: string | null;
  /** Otros tipos que trae el mismo libro (un Excel con Primeras y Segundas). */
  otros: string[];
  /** Duda entre dos bases muy parecidas. */
  duda: boolean;
  dias: number | null;
}

/** Lee un archivo (del ZIP o suelto) con las reglas de esa campaña; con `dataset`, como ese tipo. */
async function readCalls(row: Row, onStep: (s: string) => void, dataset: string | null = null): Promise<Lectura> {
  const f = row.entry;
  const file = f.file ?? new File([(await readZipEntry(f.zip!, f.entry!)) as BlobPart], f.name);
  const reader = new ExcelReader();
  try {
    const opened = await reader.open(file, row.campaign!, onStep);
    const result = dataset && dataset !== opened.result.datasetId ? await reader.analyze(dataset, onStep) : opened.result;
    const [d0, d1] = opened.result.detections ?? [];
    const esBase = (id?: string) => Boolean(id && /:base(:|$)/.test(id));
    return {
      rows: result.rows,
      sha: opened.sha,
      datasetId: result.datasetId,
      dropped: result.dropped,
      error: result.error,
      mes: result.month?.month ?? null,
      otros: [...new Set((opened.result.hojas ?? []).flatMap((h) => h.tipos))].filter((t) => t !== result.datasetId),
      duda: Boolean(d0 && d1 && esBase(d0.datasetId) && esBase(d1.datasetId) && d0.sheet === d1.sheet && d0.score - d1.score < 3),
      dias: result.diasTranscurridos ?? null,
    };
  } finally {
    reader.close();
  }
}

export function BulkUpload() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const kind: BulkKind = esTipo(params.get("tipo")) ? (params.get("tipo") as BulkKind) : "tipif";
  const tipo = TIPOS[kind];
  // Lo que se eligió: un ZIP, varios, o archivos sueltos (para el encabezado).
  const [zip, setZip] = useState<{ name: string; size: number } | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [step, setStep] = useState("");
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  // Campaña × mes que ya tiene una carga vigente de este tipo → su id (para comparar sábanas).
  const [existing, setExisting] = useState<Map<string, string>>(new Map());
  /** Consolidados: ventas cargadas por campaña × mes. */
  const [cargadas, setCargadas] = useState<Map<string, number>>(new Map());
  /** Campaña × mes que ya tienen algún archivo vigente (los consolidados traen años de historia: solo se guardan esos meses). */
  const [conDatos, setConDatos] = useState<Set<string>>(new Set());
  const [replace, setReplace] = useState(false);
  // Bases: qué hacer si el mes ya tiene base.
  const [siExiste, setSiExiste] = useState<SiExiste>("saltar");
  const [unitStatus, setUnitStatus] = useState<Record<string, UnitStatus>>({});
  const cancelled = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  // Mientras guarda, salir de la página cortaría la carga: se pide confirmar.
  useEffect(() => {
    if (phase !== "uploading" && phase !== "scanning") return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [phase]);

  const open = async (files: File[]) => {
    setError("");
    if (!files.length) return;
    const raros = files.filter((f) => !/\.zip$/i.test(f.name) && !isSheetFile(f.name));
    if (raros.length === files.length) {
      setError("Elige un ZIP o archivos de Excel (.xlsx, .xlsb, .xls, .csv).");
      return;
    }
    setPhase("listing");
    try {
      const fuentes: Fuente[] = [];
      for (const f of files) {
        if (/\.zip$/i.test(f.name)) {
          for (const entry of await listZip(f)) fuentes.push({ path: files.length > 1 ? `${f.name.replace(/\.zip$/i, "")}/${entry.path}` : entry.path, name: entry.name, zip: f, entry });
        } else {
          fuentes.push({ path: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name, name: f.name, file: f });
        }
      }
      setZip({ name: files.length === 1 ? files[0]!.name : `${files.length} archivos`, size: files.reduce((t, f) => t + f.size, 0) });
      setRows(
        fuentes.map((entry) => ({
          entry,
          campaign: guessCampaign(entry.path),
          month: null,
          dataset: null,
          status: isSheetFile(entry.name) ? "pendiente" : "no-excel",
          byMonth: {},
          rows: 0,
          dropped: 0,
          sha: "",
          note: "",
        })),
      );
      setUnitStatus({});
      setPhase("listed");
    } catch (e) {
      setError(e instanceof Error ? e.message : "No pude abrir el ZIP.");
      setPhase("idle");
    }
  };

  const sheets = rows.filter((r) => r.status !== "no-excel");
  const missingCampaign = sheets.some((r) => !r.campaign);
  // Un libro con dos bases ocupa dos filas, pero es un solo archivo.
  const archivos = new Set(sheets.map((r) => r.entry)).size;
  const setCampaign = (i: number, c: CampaignCode | null) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, campaign: c, month: null, dataset: null, status: r.status === "no-excel" ? r.status : "pendiente", byMonth: {}, rows: 0 } : r)));
  // Cambiar qué base es obliga a volver a leer el archivo (cada base tiene sus columnas).
  const setDataset = (i: number, d: string) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, dataset: d, status: "pendiente", rows: 0, note: "" } : r)));
  const setMonth = (i: number, m: string) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, month: m } : r)));

  /* Paso 1: leer cada archivo y ver de qué meses trae llamadas. */
  const scan = async () => {
    if (!zip) return;
    cancelled.current = false;
    setPhase("scanning");
    setError("");
    // Qué campaña × mes ya tiene una carga vigente de este tipo.
    try {
      const lists = await Promise.all(CAMPAIGNS.map((c) => api.uploads(c.code)));
      const vigentes = lists.flat().filter((u) => u.isCurrent && u.kind === kind && !u.isAddition);
      // Bases: por tipo de base y mes (una campaña puede tener dos bases); lo demás, por campaña y mes.
      setExisting(new Map(vigentes.map((u) => [kind === "base" ? `${u.dataset}|${u.month}` : unitKey(u.campaign, u.month), u.id] as const)));
      setConDatos(new Set(lists.flat().filter((u) => u.isCurrent).map((u) => unitKey(u.campaign, u.month))));
      setCargadas(new Map(vigentes.map((u) => [unitKey(u.campaign, u.month), u.rowsValid] as const)));
    } catch {
      /* sin la lista se trata todo como nuevo; el servidor igual guarda versiones */
    }
    const next = [...rows];
    // (El largo puede crecer: un libro con dos bases agrega una fila para la segunda.)
    for (let i = 0; i < next.length; i++) {
      if (cancelled.current) break;
      const r = next[i]!;
      if (r.status === "no-excel" || r.status === "listo") continue;
      next[i] = { ...r, status: "leyendo" };
      setRows([...next]);
      try {
        const res = await readCalls(r, (s) => setStep(`${r.entry.name}: ${s}`), r.dataset);
        if (kind === "base") {
          if (!res.datasetId || !basesDe(r.campaign!).some((d) => d.id === res.datasetId)) {
            next[i] = { ...r, status: "otro-tipo", note: res.datasetId ? `Es ${datasetLabel(res.datasetId)}: súbelo con ese tipo de carga.` : res.error ?? `No parece una base de ${getCampaign(r.campaign!).shortName}.` };
          } else {
            // Mes: del nombre del archivo (o su carpeta); si no lo dice, de las fechas de la base (si trae).
            const month = r.month ?? monthFromName(r.entry.path.replace(/\//g, " ")) ?? res.mes;
            const notas = [res.duda && !r.dataset ? "Revisa qué base es: se parece a dos." : "", res.error ?? ""].filter(Boolean).join(" ");
            next[i] = { ...r, status: "listo", dataset: res.datasetId, month, byMonth: {}, rows: res.rows.length, dropped: res.dropped, sha: res.sha, note: notas };
            // El mismo libro trae otra base (Primeras y Segundas): una fila más para guardarla también.
            for (const otra of res.otros.filter((t) => basesDe(r.campaign!).some((d) => d.id === t))) {
              if (next.some((x) => x.entry === r.entry && x.dataset === otra)) continue;
              next.splice(i + 1, 0, { ...r, dataset: otra, month, status: "pendiente", rows: 0, note: "" });
            }
          }
        } else if (res.datasetId !== `${r.campaign}:${kind}`) {
          const es = res.datasetId ? getCampaign(r.campaign!).datasets.find((d) => d.id === res.datasetId)?.label ?? res.datasetId : null;
          next[i] = { ...r, status: "otro-tipo", note: es ? `Es ${es}: súbelo con ese tipo de carga o en el Centro de carga.` : res.error ?? `No parece de ${tipo.label.toLowerCase()} de ${getCampaign(r.campaign!).shortName}.` };
        } else {
          const by = rowsByMonth(res.rows);
          // Sábana: el mes del nombre del archivo (o su carpeta); si no lo dice, el más reciente de sus ventas.
          const month = kind === "sabana" ? (monthFromName(r.entry.path.replace(/\//g, " ")) ?? mesDeSabana(by.byMonth)) : null;
          next[i] = { ...r, status: "listo", month, byMonth: by.byMonth, rows: res.rows.length, dropped: res.dropped, sha: res.sha, dias: res.dias, note: by.sinFecha ? `${fmt.format(by.sinFecha)} sin fecha` : "" };
        }
      } catch (e) {
        if (e instanceof ReadCancelled) break;
        next[i] = { ...r, status: "error", note: e instanceof Error ? e.message : "No se pudo leer." };
      }
      setRows([...next]);
    }
    setStep("");
    setPhase("planned");
  };

  const existe = useMemo(() => new Set(existing.keys()), [existing]);
  const plan = useMemo(
    () =>
      kind === "base"
        ? planBases(
            rows.flatMap((r, index) => (r.status === "listo" && r.campaign && r.month && r.dataset ? [{ index, campaign: r.campaign, dataset: r.dataset, month: r.month, rows: r.rows }] : [])),
            existe,
            siExiste,
          )
        : kind === "sabana"
        ? planSabanas(
            rows.flatMap((r, index) => (r.status === "listo" && r.campaign && r.month ? [{ index, campaign: r.campaign, month: r.month, rows: r.rows }] : [])),
            existe,
            replace,
          )
        : kind === "ventas"
        ? planVentas(
            rows.flatMap((r, index) => (r.status === "listo" && r.campaign ? [{ index, campaign: r.campaign, byMonth: r.byMonth }] : [])),
            cargadas,
            replace,
          ).filter((u) => u.month === mesEnCurso || conDatos.has(unitKey(u.campaign, u.month)))
        : planBulk(
            rows.flatMap((r, index) => (r.status === "listo" && r.campaign ? [{ index, campaign: r.campaign, byMonth: r.byMonth }] : [])),
            existe,
            replace,
          ),
    [rows, existe, replace, kind, siExiste, conDatos, cargadas],
  );
  const sinMes = porArchivo(kind) && rows.some((r) => r.status === "listo" && !r.month);
  const conflictos = plan.filter((u) => u.conflicto).length;
  const toUpload = plan.filter((u) => u.upload);
  const totalRows = toUpload.reduce((s, u) => s + u.rows, 0);

  /* Paso 2: guardar cada campaña × mes. Cada archivo se vuelve a leer una vez y sus meses se guardan en cuanto
     están completos (si un mes viene en varios archivos, se espera al último). */
  const upload = async () => {
    if (!zip) return;
    cancelled.current = false;
    setPhase("uploading");
    setError("");
    const status: Record<string, UnitStatus> = {};
    for (const u of plan) status[claveUnidad(u)] = { state: u.upload ? "pendiente" : "saltado", done: 0 };
    setUnitStatus({ ...status });
    const set = (k: string, s: UnitStatus) => {
      status[k] = s;
      setUnitStatus({ ...status });
    };

    const remaining = new Map(toUpload.map((u) => [claveUnidad(u), new Set(u.files)]));
    const acc = new Map<string, NormalizedRow[]>();
    const fileOrder = [...new Set(toUpload.flatMap((u) => u.files))].sort((a, b) => a - b);
    let stopped = false;

    const save = async (u: BulkUnit, data: NormalizedRow[]) => {
      const k = claveUnidad(u);
      const names = u.files.map((i) => rows[i]!.entry.name);
      set(k, { state: "guardando", done: 0 });
      let id: string | null = null;
      try {
        const c = await withRetry(() =>
          api.createUpload({
            campaign: u.campaign,
            dataset: u.dataset ?? `${u.campaign}:${kind}`,
            month: u.month,
            fileName: `${zip.name.endsWith("archivos") ? "" : `${zip.name} › `}${names[0]}${names.length > 1 ? ` y ${names.length - 1} más` : ""}`.slice(0, 290),
            fileSha256: rows[u.files[0]!]!.sha,
            rowsTotal: data.length,
            rowsValid: data.length,
            rowsDiscarded: 0,
            ...(u.files.length === 1 && rows[u.files[0]!]!.dias ? { diasTranscurridos: rows[u.files[0]!]!.dias! } : {}),
            // Bases: reemplaza a la del mes o se suma como adicional (con el nombre del archivo).
            ...(u.modo === "adicional" ? { mode: "adicional" as const, label: names[0]!.replace(/\.[a-z0-9]+$/i, "").slice(0, 60) } : u.modo === "reemplazar" ? { mode: "reemplazar" as const } : {}),
          }),
        );
        id = c.id;
        const ends = chunkEnds(data);
        let done = 0;
        for (let seq = 0; seq < ends.length; seq++) {
          if (cancelled.current) throw new ReadCancelled();
          const part = data.slice(seq ? ends[seq - 1] : 0, ends[seq]);
          await withRetry(() => api.sendRows(c.id, seq, part));
          done += part.length;
          set(k, { state: "guardando", done });
        }
        await withRetry(() => api.confirmUpload(c.id));
        set(k, { state: "listo", done: data.length });
      } catch (e) {
        if (id) void api.discardUpload(id).catch(() => {});
        const limit = e instanceof ApiError && e.data.code === "limite_cloudflare";
        if (limit || e instanceof ReadCancelled) stopped = true;
        set(k, {
          state: "error",
          done: 0,
          message: e instanceof ReadCancelled ? "Detenido" : limit ? "Cloudflare llegó a su límite del día" : e instanceof Error ? e.message : "No se pudo guardar.",
        });
        if (limit) setError("Cloudflare llegó al límite de escrituras del día. Lo que ya quedó guardado no se pierde: vuelve a cargar el mismo ZIP mañana y se saltan solos los meses que ya estén.");
      }
    };

    // Sábanas: cada archivo completo es la carga de su mes. Si reemplaza a una vigente, antes se comparan:
    // si la nueva trae menos (menos ventas, llega a un día anterior, le falta cosecha), no se reemplaza.
    if (porArchivo(kind)) {
      for (const u of toUpload) {
        if (stopped || cancelled.current) break;
        const k = claveUnidad(u);
        const r = rows[u.files[0]!]!;
        setStep(`Leyendo ${r.entry.name}…`);
        try {
          const data = (await readCalls(r, (s) => setStep(`${r.entry.name}: ${s}`), u.dataset ?? null)).rows;
          const vigente = kind === "sabana" ? existing.get(unitKey(u.campaign, u.month)) : undefined;
          if (vigente) {
            const diff = compareSabanas(await api.sabanaSummary(vigente), summarizeSales(data, u.month), u.month);
            if (diff.menos) {
              const que = diff.puntos.filter((p) => p.menos).map((p) => `${p.que}: ${p.antes} → ${p.ahora}`).join(" · ");
              set(k, { state: "error", done: 0, message: `Trae menos que la cargada (${que}). No se reemplazó; si es correcta, súbela en el Centro de carga.` });
              continue;
            }
          }
          setStep(`Guardando ${u.dataset ? datasetLabel(u.dataset) : getCampaign(u.campaign).shortName} de ${monthLabel(u.month)}…`);
          await save(u, data);
        } catch (e) {
          set(k, { state: "error", done: 0, message: e instanceof Error ? e.message : "No se pudo leer." });
        }
      }
    }

    for (const fi of porArchivo(kind) ? [] : fileOrder) {
      if (stopped || cancelled.current) break;
      const r = rows[fi]!;
      setStep(`Leyendo ${r.entry.name}…`);
      let data: NormalizedRow[];
      try {
        data = (await readCalls(r, (s) => setStep(`${r.entry.name}: ${s}`))).rows;
        // Consolidados: cada venta lleva de qué archivo viene (general o base especial). Al cargar uno solo, el
        // servidor conserva las ventas del otro.
        if (kind === "ventas") {
          const fuente = fuenteConsolidado(r.entry.name);
          for (const row of data) if ("extra" in row && row.extra) (row.extra as Record<string, string | number>).Fuente = fuente;
        }
      } catch (e) {
        for (const u of toUpload) if (u.files.includes(fi)) set(claveUnidad(u), { state: "error", done: 0, message: e instanceof Error ? e.message : "No se pudo leer." });
        continue;
      }
      const byMonth = new Map<string, NormalizedRow[]>();
      for (const row of data) {
        const m = rowMonth(row);
        if (!m) continue;
        const list = byMonth.get(m);
        if (list) list.push(row);
        else byMonth.set(m, [row]);
      }
      for (const [m, list] of byMonth) {
        const k = unitKey(r.campaign!, m);
        const left = remaining.get(k);
        if (!left || status[k]?.state === "error") continue;
        const merged = acc.get(k);
        if (merged) merged.push(...list);
        else acc.set(k, list);
        left.delete(fi);
        if (left.size === 0) {
          setStep(`Guardando ${getCampaign(r.campaign!).shortName} de ${monthLabel(m)}…`);
          await save(toUpload.find((u) => claveUnidad(u) === k)!, acc.get(k)!);
          acc.delete(k);
          if (stopped || cancelled.current) break;
        }
      }
    }
    setStep("");
    await Promise.all([qc.invalidateQueries({ queryKey: ["uploads"] }), qc.invalidateQueries({ queryKey: ["analysis"] }), qc.invalidateQueries({ queryKey: ["cliente"] })]);
    setPhase(stopped || cancelled.current ? "stopped" : "done");
  };

  const reset = () => {
    cancelled.current = true;
    setZip(null);
    setRows([]);
    setUnitStatus({});
    setError("");
    setPhase("idle");
    if (input.current) input.current.value = "";
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const fs = [...e.dataTransfer.files];
    if (fs.length && (phase === "idle" || phase === "listed" || phase === "planned" || phase === "done" || phase === "stopped")) void open(fs);
  };

  /** "1 base", "3 meses"… (cada carga es un mes; en bases, una base). */
  const cuantas = (n: number) => (kind === "base" ? (n === 1 ? "1 base" : `${n} bases`) : n === 1 ? "1 mes" : `${n} meses`);
  const guardadas = (n: number) => `${cuantas(n)} ${kind === "base" ? (n === 1 ? "guardada" : "guardadas") : n === 1 ? "guardado" : "guardados"}`;
  const busy = phase === "scanning" || phase === "uploading" || phase === "listing";
  const read = rows.filter((r) => r.status === "listo");
  const byCampaign = CAMPAIGNS.map((c) => ({ c, units: plan.filter((u) => u.campaign === c.code) })).filter((x) => x.units.length);
  const saved = Object.values(unitStatus).filter((s) => s.state === "listo").length;
  const failed = Object.values(unitStatus).filter((s) => s.state === "error").length;

  return (
    <>
      <PageHeader
        title="Carga masiva"
        subtitle={`Un ZIP o varios archivos de ${tipo.label.toLowerCase()} de varios meses y campañas a la vez: se reconoce cada archivo y ${tipo.detalle}.`}
        actions={
          <Link to="/carga" className="inline-flex items-center gap-2 text-[13px] font-medium text-brand-600 hover:underline">
            <ArrowLeft className="size-4" aria-hidden /> Centro de carga
          </Link>
        }
      />

      <div role="tablist" aria-label="Qué vas a cargar" className="mb-5 flex flex-wrap gap-2">
        {(Object.keys(TIPOS) as BulkKind[]).map((k) => (
          <button
            key={k}
            role="tab"
            aria-selected={k === kind}
            disabled={busy}
            onClick={() => {
              if (k === kind) return;
              reset();
              setParams({ tipo: k });
            }}
            className={`rounded-full border px-4 py-1.5 text-[13px] transition-colors disabled:opacity-50 ${
              k === kind ? "border-brand-500 bg-brand-50 font-medium text-brand-600 dark:bg-brand-500/15 dark:text-white" : "border-hair text-ink-soft hover:border-brand-500/50"
            }`}
          >
            {TIPOS[k].label}
          </button>
        ))}
      </div>

      {(phase === "idle" || phase === "listing") && (
        <Card className="mb-6">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
            onClick={() => phase === "idle" && input.current?.click()}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-14 text-center transition-colors ${
              dragging ? "border-brand-500 bg-brand-50 dark:bg-brand-500/10" : "border-slate-300 hover:border-brand-500/60 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/40"
            }`}
          >
            {phase === "listing" ? <LoaderCircle className="mb-3 size-10 animate-spin text-brand-500" aria-hidden /> : <FileArchive className="mb-3 size-10 text-brand-500" aria-hidden />}
            <p className="font-medium">{phase === "listing" ? "Abriendo los archivos…" : `Arrastra aquí tus ${tipo.label.toLowerCase()}: un ZIP tal cual o varios archivos de Excel a la vez`}</p>
            <p className="mt-1 max-w-lg text-sm text-slate-500">
              La campaña se toma del nombre del archivo o de su carpeta (TDC, Extra, CDC, UPIN, Seguros, DOMI).{" "}
              {kind === "sabana"
                ? "El mes se toma del nombre del archivo; puedes corregirlo antes de guardar."
                : `El mes, de la fecha de cada ${kind === "tipif" ? "llamada" : "venta"}.`}
            </p>
            <input
              ref={input}
              type="file"
              multiple
              accept=".zip,.xlsx,.xlsb,.xls,.xlsm,.csv"
              className="hidden"
              onChange={(e) => {
                const fs = [...(e.target.files ?? [])];
                if (fs.length) void open(fs);
              }}
            />
          </div>
          {error && (
            <div className="mt-4">
              <ErrorMessage>{error}</ErrorMessage>
            </div>
          )}
        </Card>
      )}

      {zip && phase !== "idle" && phase !== "listing" && (
        <Card className="mb-6 p-0">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
            <div className="flex items-center gap-3">
              <FileArchive className="size-5 text-brand-500" aria-hidden />
              <div>
                <p className="font-semibold">{zip.name}</p>
                <p className="text-sm text-slate-500">
                  {(zip.size / 1024 / 1024).toFixed(1)} MB · {archivos === 1 ? "1 archivo de Excel" : `${archivos} archivos de Excel`}
                  {read.length > 0 && ` · ${fmt.format(read.reduce((s, r) => s + r.rows, 0))} ${tipo.filas} leídas`}
                </p>
              </div>
            </div>
            {!busy && (
              <Button variant="secondary" onClick={reset}>
                Elegir otros archivos
              </Button>
            )}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-slate-500 uppercase">
                <tr className="border-b border-slate-200 dark:border-slate-800">
                  <th className="px-5 py-2.5 font-semibold">Archivo</th>
                  <th className="px-3 py-2.5 font-semibold">Campaña</th>
                  <th className="px-3 py-2.5 text-right font-semibold">{tipo.filas.charAt(0).toUpperCase() + tipo.filas.slice(1)}</th>
                  <th className="px-5 py-2.5 font-semibold">{kind === "sabana" ? "Mes de la sábana" : kind === "base" ? "Base y mes" : "Meses"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rows.map((r, i) => (
                  <tr key={`${r.entry.path}|${r.dataset ?? ""}`} className={r.status === "no-excel" ? "text-slate-400" : ""}>
                    <td className="max-w-80 px-5 py-2.5">
                      <p className="truncate font-medium" title={r.entry.path}>
                        {r.entry.name}
                      </p>
                      {r.entry.path !== r.entry.name && <p className="truncate text-xs text-slate-500">{r.entry.path.slice(0, -r.entry.name.length - 1)}</p>}
                    </td>
                    <td className="px-3 py-2.5">
                      {r.status === "no-excel" ? (
                        <span className="text-xs">No es Excel: se ignora</span>
                      ) : (
                        <select
                          aria-label={`Campaña de ${r.entry.name}`}
                          disabled={busy || r.status === "listo"}
                          value={r.campaign ?? ""}
                          onChange={(e) => setCampaign(i, (e.target.value || null) as CampaignCode | null)}
                          className={`rounded-lg border bg-white px-2.5 py-1.5 text-sm dark:bg-slate-900 ${r.campaign ? "border-slate-300 dark:border-slate-700" : "border-amber-400"}`}
                        >
                          <option value="">Elige la campaña…</option>
                          {CAMPAIGNS.map((c) => (
                            <option key={c.code} value={c.code}>
                              {c.shortName}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{r.status === "listo" ? fmt.format(r.rows) : ""}</td>
                    <td className="px-5 py-2.5 text-xs text-slate-600 dark:text-slate-300">
                      {r.status === "leyendo" && (
                        <span className="inline-flex items-center gap-1.5 text-brand-600">
                          <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> Leyendo…
                        </span>
                      )}
                      {kind === "base" && r.campaign && (r.status === "listo" || r.dataset) && (
                        <select
                          aria-label={`Base de ${r.entry.name}`}
                          disabled={busy}
                          value={r.dataset ?? ""}
                          onChange={(e) => setDataset(i, e.target.value)}
                          className="mr-2 mb-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                        >
                          {basesDe(r.campaign).map((d) => (
                            <option key={d.id} value={d.id}>
                              {d.label}
                            </option>
                          ))}
                        </select>
                      )}
                      {r.status === "listo" && porArchivo(kind) && (
                        <span className="inline-flex flex-wrap items-center gap-2">
                          <select
                            aria-label={`Mes de ${r.entry.name}`}
                            disabled={busy}
                            value={r.month ?? ""}
                            onChange={(e) => setMonth(i, e.target.value)}
                            className={`rounded-lg border bg-white px-2.5 py-1.5 text-sm capitalize dark:bg-slate-900 ${r.month ? "border-slate-300 dark:border-slate-700" : "border-amber-400"}`}
                          >
                            <option value="">Elige el mes…</option>
                            {[...new Set([...(r.month ? [r.month] : []), ...Object.keys(r.byMonth), ...ultimosMeses])]
                              .sort()
                              .reverse()
                              .map((m) => (
                                <option key={m} value={m}>
                                  {monthLabel(m)}
                                </option>
                              ))}
                          </select>
                          {(() => {
                            const cosecha = kind === "sabana" ? Object.keys(r.byMonth).filter((m) => r.month && m < r.month).length : 0;
                            return cosecha > 0 ? <span className="text-slate-500">con cosecha de {cosecha === 1 ? "1 mes anterior" : `${cosecha} meses anteriores`}</span> : null;
                          })()}
                        </span>
                      )}
                      {r.status === "listo" &&
                        !porArchivo(kind) &&
                        Object.entries(r.byMonth)
                          .sort(([a], [b]) => a.localeCompare(b))
                          .map(([m, n]) => `${monthLabel(m).split(" ")[0]} ${m.slice(2, 4)}: ${fmt.format(n)}`)
                          .join(" · ")}
                      {(r.status === "otro-tipo" || r.status === "error") && <span className="text-amber-700 dark:text-amber-300">{r.note}</span>}
                      {r.status === "listo" && r.note && <span className="text-slate-400"> · {r.note}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {(phase === "listed" || phase === "scanning") && (
            <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 px-5 py-4 dark:border-slate-800">
              <Button onClick={scan} disabled={busy || missingCampaign || !sheets.length} loading={phase === "scanning"}>
                {porArchivo(kind) ? "Leer y reconocer el mes" : "Leer y repartir por mes"}
              </Button>
              {phase === "scanning" && (
                <>
                  <span className="text-xs text-slate-500" aria-live="polite">
                    {step}
                  </span>
                  <Button variant="secondary" onClick={() => (cancelled.current = true)}>
                    Detener
                  </Button>
                </>
              )}
              {missingCampaign && phase === "listed" && <span className="text-xs text-amber-700 dark:text-amber-300">Elige la campaña de los archivos marcados.</span>}
            </div>
          )}
        </Card>
      )}

      {(phase === "planned" || phase === "uploading" || phase === "done" || phase === "stopped") && (
        <Card className="mb-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold">Reparto por campaña y mes</h2>
              <p className="mt-0.5 text-sm text-slate-500">
                {kind === "base"
                  ? toUpload.length === 1
                    ? "1 base por guardar"
                    : `${toUpload.length} bases por guardar`
                  : toUpload.length === 1
                    ? "1 mes por guardar"
                    : `${toUpload.length} meses por guardar`}{" "}
                · {fmt.format(totalRows)} {tipo.filas}
                {plan.length - toUpload.length - conflictos > 0 &&
                  (kind === "ventas"
                    ? ` · ${plan.length - toUpload.length - conflictos} ${plan.length - toUpload.length - conflictos === 1 ? "mes sin ventas nuevas se salta" : "meses sin ventas nuevas se saltan"}`
                    : ` · ${plan.length - toUpload.length - conflictos} ya cargados se saltan`)}
              </p>
              {(conflictos > 0 || sinMes) && (
                <p className="mt-1 text-sm text-amber-700 dark:text-amber-300">
                  {conflictos > 0 && "Hay meses con dos sábanas: corrige arriba el mes de una de ellas (mientras tanto ese mes no se guarda). "}
                  {sinMes && `Hay ${kind === "base" ? "bases" : "sábanas"} sin mes: elígelo arriba (mientras tanto no se guardan).`}
                </p>
              )}
            </div>
            {kind === "base" && plan.some((u) => u.exists) && phase === "planned" && (
              <label className="flex items-center gap-2 text-sm">
                Si el mes ya tiene esa base:
                <select value={siExiste} onChange={(e) => setSiExiste(e.target.value as SiExiste)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900">
                  <option value="saltar">se salta</option>
                  <option value="reemplazar">la reemplaza</option>
                  <option value="adicional">se suma como adicional</option>
                </select>
              </label>
            )}
            {kind !== "base" && plan.some((u) => u.exists) && phase === "planned" && (
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input type="checkbox" className="accent-brand-500" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
                {kind === "ventas" ? "Reemplazar también los meses donde el consolidado trae menos ventas que las cargadas" : `Reemplazar los meses que ya tienen ${tipo.label.toLowerCase()}`}
                {kind === "sabana" && " (si la nueva trae menos que la cargada, no se reemplaza)"}
              </label>
            )}
          </div>

          <div className="mt-5 grid gap-6 lg:grid-cols-2 2xl:grid-cols-3">
            {byCampaign.map(({ c, units }) => (
              <div key={c.code}>
                <p className="mb-2 text-sm font-semibold">{c.shortName}</p>
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                  {units.map((u) => {
                    const k = claveUnidad(u);
                    const st = unitStatus[k];
                    return (
                      <li key={k} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3.5 py-2 text-sm">
                        <span className="w-32 capitalize">{monthLabel(u.month)}</span>
                        {u.dataset && <span className="text-xs text-slate-500">{datasetLabel(u.dataset)}</span>}
                        <span className="flex-1 text-right text-slate-600 tabular-nums dark:text-slate-300">{fmt.format(u.rows)}</span>
                        <span className="w-44 text-right text-xs">
                          {st?.state === "listo" ? (
                            <span className="inline-flex items-center gap-1 text-emerald-600">
                              <CircleCheck className="size-3.5" aria-hidden /> Guardado
                            </span>
                          ) : st?.state === "guardando" ? (
                            <span className="text-brand-600 tabular-nums">Guardando {u.rows ? Math.round((st.done / u.rows) * 100) : 0}%</span>
                          ) : st?.state === "error" ? (
                            <span className="text-amber-700 dark:text-amber-300" title={st.message}>
                              {st.message ?? "No se guardó"}
                            </span>
                          ) : u.conflicto ? (
                            <span className="text-amber-700 dark:text-amber-300">{u.files.length} sábanas de este mes</span>
                          ) : u.modo === "adicional" ? (
                            <span className="text-brand-600">Se suma como adicional</span>
                          ) : u.modo === "nueva" ? (
                            <span className="text-slate-500">Nueva</span>
                          ) : u.cargadas !== undefined ? (
                            u.rows > u.cargadas ? (
                              <span className="text-brand-600">+{fmt.format(u.rows - u.cargadas)} ventas nuevas</span>
                            ) : u.rows === u.cargadas ? (
                              <span className="text-slate-400">Sin ventas nuevas: se salta</span>
                            ) : u.upload ? (
                              <span className="text-amber-700 dark:text-amber-300">Trae {fmt.format(u.cargadas - u.rows)} menos: reemplaza</span>
                            ) : (
                              <span className="text-slate-400" title={`Cargadas: ${fmt.format(u.cargadas)}`}>
                                Trae {fmt.format(u.cargadas - u.rows)} menos: se salta
                              </span>
                            )
                          ) : !u.upload ? (
                            <span className="text-slate-400">Ya cargado: se salta</span>
                          ) : u.exists ? (
                            <span className="text-amber-700 dark:text-amber-300">Reemplaza al cargado</span>
                          ) : (
                            <span className="text-slate-500">{u.files.length > 1 ? `Nuevo · ${u.files.length} archivos` : "Nuevo"}</span>
                          )}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>

          {totalRows > FREE_DAILY_ROWS && phase === "planned" && (
            <p className="mt-5 flex gap-2 rounded-xl bg-blue-50 px-3.5 py-2.5 text-sm text-blue-800 dark:bg-blue-500/10 dark:text-blue-200">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              Son {fmt.format(totalRows)} {tipo.filas}. Si tu plan de Cloudflare es el gratuito (100 000 filas escritas por día), la carga se detiene sola al llegar al límite: lo guardado no se
              pierde y mañana vuelves a cargar el mismo ZIP; los meses ya guardados se saltan.
            </p>
          )}
          {error && (
            <div className="mt-4">
              <ErrorMessage>{error}</ErrorMessage>
            </div>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-3">
            {phase === "planned" && (
              <Button onClick={upload} disabled={!toUpload.length}>
                <CloudUpload className="size-4" aria-hidden /> Guardar {cuantas(toUpload.length)}
              </Button>
            )}
            {phase === "uploading" && (
              <>
                <span className="inline-flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300" aria-live="polite">
                  <LoaderCircle className="size-4 animate-spin text-brand-500" aria-hidden />
                  {step || "Guardando…"} ({saved} de {toUpload.length})
                </span>
                <Button variant="secondary" onClick={() => (cancelled.current = true)}>
                  Detener
                </Button>
                <span className="w-full text-xs text-slate-400">No cierres esta pestaña hasta que termine.</span>
              </>
            )}
            {(phase === "done" || phase === "stopped") && (
              <>
                <p className="text-sm">
                  {phase === "done" && saved === 0 && failed > 0 ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-amber-700 dark:text-amber-300">
                      <TriangleAlert className="size-4" aria-hidden /> No se guardó ningún mes: revisa el aviso de cada uno.
                    </span>
                  ) : phase === "done" ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
                      <CircleCheck className="size-4" aria-hidden /> Listo: {guardadas(saved)}
                      {failed > 0 && `, ${failed} con error`}.
                    </span>
                  ) : (
                    <span className="text-amber-700 dark:text-amber-300">
                      Se detuvo con {guardadas(saved)}. Vuelve a cargar los mismos archivos para continuar: lo ya guardado se salta.
                    </span>
                  )}
                </p>
                <Button variant="secondary" onClick={reset}>
                  Cargar otros archivos
                </Button>
              </>
            )}
          </div>
        </Card>
      )}
    </>
  );
}
