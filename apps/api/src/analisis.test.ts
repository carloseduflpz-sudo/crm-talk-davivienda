/* Las cifras del análisis se comparan contra un cálculo hecho a mano sobre los mismos datos. */
import type { CampaignAnalysis } from "@crm/core";
import { beforeAll, describe, expect, it } from "vitest";
import { memoryD1 } from "../test/d1";
import { agruparDocumentos } from "./analisis";
import { createApp } from "./app";
import { SESSION_COOKIE } from "./auth";
import type { Env } from "./env";

const app = createApp();
let env: Env;
let cookie = "";

async function call(method: string, path: string, body?: unknown) {
  const res = await app.handle(
    new Request("https://crm.test/api" + path, {
      method,
      headers: { cookie: `${SESSION_COOKIE}=${cookie}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
    () => {},
  );
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.match(new RegExp(`${SESSION_COOKIE}=([^;]*)`))?.[1] ?? "";
  return { status: res.status, data: (await res.json()) as Record<string, unknown> };
}

async function load(dataset: string, month: string, rows: unknown[]) {
  const c = await call("POST", "/cargas", { campaign: dataset.split(":")[0], dataset, month, fileName: "x.xlsx", fileSha256: "c".repeat(64), rowsTotal: rows.length, rowsValid: rows.length, rowsDiscarded: 0 });
  expect(c.status, String(c.data.error)).toBe(201);
  expect((await call("POST", `/cargas/${c.data.id}/filas`, { seq: 0, rows })).status).toBe(200);
  expect((await call("POST", `/cargas/${c.data.id}/confirmar`, {})).status).toBe(200);
}

/* ---------- datos inventados con resultado conocido ---------- */
const STATUS = ["ENTREGADA", "APROBADA", "RECHAZADA", "EN ANALISIS", "RECHAZADA"];
const sabanaSep = Array.from({ length: 20 }, (_, i) => ({
  niu: String(100 + i),
  saleDate: `2026-09-${String(1 + (i % 10)).padStart(2, "0")}`,
  executive: i % 2 ? "Ana" : "Luis",
  statusRaw: STATUS[i % 5],
  reason: STATUS[i % 5] === "RECHAZADA" ? (i % 3 ? "Score" : "Capacidad") : null,
}));
const sabanaAgo = Array.from({ length: 6 }, (_, i) => ({ niu: String(900 + i), saleDate: "2026-08-15", executive: "Ana", statusRaw: i < 4 ? "ENTREGADA" : "RECHAZADA" }));
const basePrimeras = Array.from({ length: 30 }, (_, i) => ({ niu: String(100 + i), profile: i % 3 ? "Asalariado" : "Independiente" }));
const baseSegundas = Array.from({ length: 10 }, (_, i) => ({ niu: String(125 + i), profile: "Asalariado" })); // 5 repetidos con primeras
const calls = [
  // cliente 100: no contesta, luego venta en el 2.º intento
  { niu: "100", agent: "Ana", calledAt: "2026-09-01T09:00:00", category: "No contacto", tipologia: "No contesta" },
  { niu: "100", agent: "Ana", calledAt: "2026-09-02T09:00:00", category: "Contacto efectivo positivo", tipologia: "Venta realizada" },
  // cliente 101: venta al primer intento
  { niu: "101", agent: "Luis", calledAt: "2026-09-01T10:00:00", category: "Contacto efectivo positivo", tipologia: "Venta realizada" },
  // cliente 102: negativo
  { niu: "102", agent: "Luis", calledAt: "2026-09-01T11:00:00", category: "Contacto efectivo negativo", tipologia: "No le interesa" },
  // cliente 103: mensaje con familiar (no efectivo), 3 intentos
  { niu: "103", agent: "Ana", calledAt: "2026-09-01T12:00:00", category: "Contacto no efectivo", tipologia: "Mensaje con familiar" },
  { niu: "103", agent: "Ana", calledAt: "2026-09-02T12:00:00", category: "No contacto", tipologia: "Buzon de voz" },
  { niu: "103", agent: "Luis", calledAt: "2026-09-03T12:00:00", category: "No contacto", tipologia: "Buzon de voz" },
  // llamada sin NIU
  { niu: "", agent: "Luis", calledAt: "2026-09-03T13:00:00", category: "Sin Tipificar", tipologia: "Sin Tipificar" },
];
const crm = [
  { niu: "100", agent: "Ana", enteredAt: "2026-09-02T09:10:00", product: "Clásica" },
  { niu: "101", agent: "Luis", enteredAt: "2026-09-01T10:10:00", product: "Oro" },
  { niu: "555", agent: "Luis", enteredAt: "2026-09-03T10:10:00", product: "Oro" }, // aún sin estatus del banco
];

let a: CampaignAnalysis;
beforeAll(async () => {
  env = { ASSETS: {} as Fetcher, DB: memoryD1(), FILES: { head: async () => null } as unknown as R2Bucket, APP_ENV: "production", SETUP_TOKEN: "clave-de-configuracion-123" };
  await call("POST", "/auth/configurar", { token: env.SETUP_TOKEN, username: "carlos", displayName: "Carlos", password: "Davivienda2026" });
  await load("tdc:sabana", "2026-08", sabanaAgo);
  await load("tdc:sabana", "2026-09", sabanaSep);
  await load("tdc:base:primeras", "2026-09", basePrimeras);
  await load("tdc:base:segundas", "2026-09", baseSegundas);
  await load("tdc:tipif", "2026-09", calls);
  await load("tdc:ventas", "2026-09", crm);
  expect((await call("PUT", "/metas", { campaign: "tdc", month: "2026-09", salesGoal: 40, agents: 2 })).status).toBe(200);
  const r = await call("GET", "/analisis/tdc?mes=2026-09");
  expect(r.status, String(r.data.error)).toBe(200);
  a = r.data.analysis as CampaignAnalysis;
});

describe("análisis TDC septiembre (datos de prueba)", () => {
  it("meses disponibles y archivos vigentes", () => {
    expect(a.months).toEqual(["2026-09", "2026-08"]);
    expect(a.loaded.map((l) => l.dataset).sort()).toEqual(["tdc:base:primeras", "tdc:base:segundas", "tdc:sabana", "tdc:tipif", "tdc:ventas"]);
  });

  it("fechas: hasta qué día llegan los datos; ningún archivo trae filas de otro mes", () => {
    expect(a.fechas).toEqual({ hasta: "2026-09-10", fuera: [] });
  });

  it("ventas: totales, aprobación y rechazo por motivo", () => {
    const apr = sabanaSep.filter((r) => r.statusRaw === "ENTREGADA" || r.statusRaw === "APROBADA").length;
    const rech = sabanaSep.filter((r) => r.statusRaw === "RECHAZADA").length;
    expect(a.ventas).toMatchObject({ total: 20, aprobadas: apr, rechazadas: rech, enProceso: 20 - apr - rech });
    expect(a.ventas!.aprobacion).toBeCloseTo((apr / (apr + rech)) * 100, 6);
    const motivos = Object.entries(
      sabanaSep.filter((r) => r.reason).reduce<Record<string, number>>((m, r) => ((m[r.reason!] = (m[r.reason!] ?? 0) + 1), m), {}),
    ).sort((x, y) => y[1] - x[1]);
    expect(a.ventas!.rechazoPorMotivo.map((m) => [m.label, m.value])).toEqual(motivos);
  });

  it("ventas por ejecutivo y por día", () => {
    const ana = sabanaSep.filter((r) => r.executive === "Ana");
    const row = a.ventas!.porEjecutivo.find((e) => e.agent === "Ana")!;
    expect(row.ventas).toBe(ana.length);
    expect(row.aprobadas).toBe(ana.filter((r) => ["ENTREGADA", "APROBADA"].includes(r.statusRaw!)).length);
    expect(a.ventas!.porDia).toHaveLength(10);
    expect(a.ventas!.porDia.reduce((s, d) => s + d.ventas, 0)).toBe(20);
  });

  it("comparativo mensual incluye agosto y septiembre", () => {
    expect(a.ventas!.mensual.map((m) => [m.month, m.ventas, m.aprobadas, m.rechazadas])).toEqual([
      ["2026-08", 6, 4, 2],
      ["2026-09", 20, a.ventas!.aprobadas, a.ventas!.rechazadas],
    ]);
  });

  it("base: clientes únicos entre las dos bases y cruce por perfil", () => {
    const unicos = new Set([...basePrimeras, ...baseSegundas].map((b) => b.niu));
    expect(a.base!.total).toBe(unicos.size); // 35
    const sabanaNius = new Set(sabanaSep.map((s) => s.niu));
    const conVenta = [...unicos].filter((nu) => sabanaNius.has(nu)).length;
    expect(a.base!.porPerfil.reduce((s, p) => s + p.conVenta, 0)).toBe(conVenta);
    expect(a.base!.porPerfil.reduce((s, p) => s + p.base, 0)).toBe(unicos.size);
  });

  it("llamadas: contactabilidad, registros, intentos y ventas por intento", () => {
    const L = a.llamadas!;
    expect(L.total).toBe(8);
    expect(L.registros).toBe(4);
    // efectivo = venta + negativo + no efectivo (regla por defecto): 2 ventas + 1 negativo + 1 mensaje
    expect(L.efectivos).toBe(4);
    expect(L.contactabilidad).toBeCloseTo(50, 6);
    expect(L.ventasPrimerIntento).toBe(1);
    expect(L.ventasRellamado).toBe(1);
    expect(L.primerContacto).toBe(4);
    expect(L.seguimiento).toBe(3);
    expect(L.intentos).toEqual([
      { intentos: "1", clientes: 2 },
      { intentos: "2", clientes: 1 },
      { intentos: "3", clientes: 1 },
    ]);
    expect(L.ventasUnicas).toBe(2);
    // Penetración: clientes de la base con venta en la sábana (NIU 100–119, los 20 están en la base) ÷ 35 de la base.
    expect(a.base!.ventasEnBase).toBe(20);
    expect(L.penetracion).toBeCloseTo((20 / 35) * 100, 6);
    const ana = L.porAgente.find((x) => x.agent === "Ana")!;
    expect(ana).toMatchObject({ llamadas: 4, registros: 2, ventas: 1, noContacto: 2, efectivos: 2 });
  });

  it("CRM: ventas capturadas y cuántas ya tienen estatus del banco", () => {
    expect(a.crm).toMatchObject({ total: 3, conEstatusBanco: 2 });
  });

  it("cumplimiento: solo cuenta lo entregado, en días hábiles (lunes a viernes por defecto)", () => {
    const c = a.cumplimiento;
    const entregadas = sabanaSep.filter((r) => r.statusRaw === "ENTREGADA");
    expect(c.config).toEqual({ estatus: ["ENTREGADA"], estatusPorDefecto: true, diasSemana: [1, 2, 3, 4, 5], feriados: [], mediosDias: [] });
    expect(c.estatusDisponibles.find((e) => e.label === "APROBADA")?.cuenta).toBe(false);
    expect(c).toMatchObject({ meta: 40, agentes: 2, metaPorAgente: 20, ventas: entregadas.length, ventasTotales: 20, fechaCorte: "2026-09-10" });
    // Septiembre 2026: 22 días hábiles; al jueves 10 van 8 (1 sep es martes).
    expect(c).toMatchObject({ diasDelMes: 22, diaDelMes: 8, diasRestantes: 14, faltan: 40 - entregadas.length });
    expect(c.avance).toBeCloseTo((entregadas.length / 40) * 100, 6);
    expect(c.ritmoDiario).toBeCloseTo(entregadas.length / 8, 6);
    expect(c.proyeccion).toBe(Math.round(entregadas.length + (entregadas.length / 8) * 14));
    expect(c.ritmoNecesario).toBeCloseTo((40 - entregadas.length) / 14, 6);
    expect(c.esperado).toBeCloseTo((40 * 8) / 22, 6);
    const ana = c.porAgente.find((x) => x.agent === "Ana")!;
    const anaEntregadas = entregadas.filter((r) => r.executive === "Ana").length;
    expect(ana).toMatchObject({ ventas: anaEntregadas, total: sabanaSep.filter((r) => r.executive === "Ana").length, gap: 20 - anaEntregadas });
    expect(c.feriadosSugeridos.map((f) => f.date)).toEqual(["2026-09-15"]);
  });

  it("sin mes pedido usa el más reciente; un mes sin archivos no rompe nada", async () => {
    const r = await call("GET", "/analisis/tdc");
    expect((r.data.analysis as CampaignAnalysis).month).toBe("2026-09");
    const vacio = (await call("GET", "/analisis/upin")).data.analysis as CampaignAnalysis;
    expect(vacio).toMatchObject({ month: null, months: [], ventas: null, base: null, llamadas: null, crm: null });
  });

  it("la meta guarda qué estatus cuentan, los días hábiles y los feriados", async () => {
    const put = await call("PUT", "/metas", { campaign: "tdc", month: "2026-09", salesGoal: 40, agents: 2, countedStatuses: ["ENTREGADA", "APROBADA"], workDays: [1, 2, 3, 4, 5], holidays: ["2026-09-15"] });
    expect(put.status, String(put.data.error)).toBe(200);
    const c = ((await call("GET", "/analisis/tdc?mes=2026-09")).data.analysis as CampaignAnalysis).cumplimiento;
    expect(c.config).toEqual({ estatus: ["ENTREGADA", "APROBADA"], estatusPorDefecto: false, diasSemana: [1, 2, 3, 4, 5], feriados: ["2026-09-15"], mediosDias: [] });
    expect(c.ventas).toBe(sabanaSep.filter((r) => r.statusRaw === "ENTREGADA" || r.statusRaw === "APROBADA").length);
    expect(c).toMatchObject({ diasDelMes: 21, diaDelMes: 8, diasRestantes: 13 });
    // Medio día (como el 24 y el 31 de diciembre): vale 0.5. El 4 ya pasó al corte; el 30 no. El 15 es feriado: no cuenta.
    const medio = await call("PUT", "/metas", { campaign: "tdc", month: "2026-09", salesGoal: 40, agents: 2, countedStatuses: ["ENTREGADA", "APROBADA"], workDays: [1, 2, 3, 4, 5], holidays: ["2026-09-15"], halfDays: ["2026-09-04", "2026-09-30", "2026-09-15"] });
    expect(medio.status, String(medio.data.error)).toBe(200);
    const cm = ((await call("GET", "/analisis/tdc?mes=2026-09")).data.analysis as CampaignAnalysis).cumplimiento;
    expect(cm.config.mediosDias).toEqual(["2026-09-04", "2026-09-30"]);
    expect(cm).toMatchObject({ diasDelMes: 20, diaDelMes: 7.5, diasRestantes: 12.5 });
    expect(cm.esperado).toBeCloseTo((40 * 7.5) / 20, 9);
    // Sábados también: septiembre suma 4 sábados (5, 12, 19, 26); al día 10 ya pasó el 5.
    await call("PUT", "/metas", { campaign: "tdc", month: "2026-09", salesGoal: 40, agents: 2, countedStatuses: null, workDays: [1, 2, 3, 4, 5, 6], holidays: [] });
    const c2 = ((await call("GET", "/analisis/tdc?mes=2026-09")).data.analysis as CampaignAnalysis).cumplimiento;
    expect(c2).toMatchObject({ diasDelMes: 26, diaDelMes: 9 });
    expect(c2.config.estatusPorDefecto).toBe(true);
    // Se deja como al inicio para las demás pruebas.
    await call("PUT", "/metas", { campaign: "tdc", month: "2026-09", salesGoal: 40, agents: 2 });
  });

  it("CDC y Extra: la meta se mide en dólares (monto de lo aplicado o desembolsado)", async () => {
    await load("cdc:sabana", "2026-09", [
      { niu: "1", saleDate: "2026-09-01", executive: "Ana", statusRaw: "APLICADA", amount: 1000 },
      { niu: "2", saleDate: "2026-09-02", executive: "Ana", statusRaw: "APLICADA", amount: 2500.5 },
      { niu: "3", saleDate: "2026-09-03", executive: "Luis", statusRaw: "APLICADA", amount: 500 },
      { niu: "4", saleDate: "2026-09-03", executive: "Luis", statusRaw: "NO APLICA", amount: 900 },
    ]);
    expect((await call("PUT", "/metas", { campaign: "cdc", month: "2026-09", salesGoal: 10000.5, agents: 2 })).status).toBe(200);
    const c = ((await call("GET", "/analisis/cdc?mes=2026-09")).data.analysis as CampaignAnalysis).cumplimiento;
    expect(c).toMatchObject({ unidad: "monto", meta: 10000.5, ventas: 4000.5, ventasTotales: 4900.5, operaciones: 3, operacionesTotales: 4 });
    expect(c.porAgente.find((x) => x.agent === "Ana")).toMatchObject({ ventas: 3500.5, operaciones: 2, total: 3500.5 });
    expect(c.estatusDisponibles.find((e) => e.label === "NO APLICA")).toMatchObject({ value: 1, monto: 900, cuenta: false });
    expect(a.cumplimiento.unidad).toBe("ventas"); // TDC se mide en ventas
    // MTD: la meta repartida en días hábiles; corte jueves 3 de septiembre = día hábil 3 de 22.
    expect(c).toMatchObject({ fechaCorte: "2026-09-03", diaDelMes: 3, diasDelMes: 22 });
    expect(c.esperado).toBeCloseTo((10000.5 * 3) / 22, 6);
    expect(c.avanceMTD).toBeCloseTo((4000.5 / ((10000.5 * 3) / 22)) * 100, 6);
    const anaMTD = c.porAgente.find((x) => x.agent === "Ana")!;
    expect(anaMTD.metaMTD).toBeCloseTo((5000.25 * 3) / 22, 6);
    expect(anaMTD.gapMTD).toBeCloseTo((5000.25 * 3) / 22 - 3500.5, 6);
    // La pestaña Ventas también trae los montos.
    const v = ((await call("GET", "/analisis/cdc?mes=2026-09")).data.analysis as CampaignAnalysis).ventas!;
    expect(v.monto).toEqual({ total: 4900.5, aprobado: 4000.5, rechazado: 900, noDesembolsado: 0, enProceso: 0 });
    expect(v.porEjecutivo.find((x) => x.agent === "Luis")).toMatchObject({ monto: 1400, montoAprobado: 500 });
    expect(v.porDia.find((d) => d.date === "2026-09-03")).toMatchObject({ monto: 1400, montoAprobado: 500 });
  });

  it("CDC y Extra: No desembolsado va aparte del rechazo (No aplica); los % son sobre evaluadas", async () => {
    await load("cdc:sabana", "2026-10", [
      { niu: "11", saleDate: "2026-10-01", executive: "Ana", statusRaw: "APLICADA", amount: 1000 },
      { niu: "12", saleDate: "2026-10-01", executive: "Ana", statusRaw: "NO APLICA", amount: 200 },
      { niu: "13", saleDate: "2026-10-02", executive: "Luis", statusRaw: "No Desembolsado", amount: 300 },
      { niu: "14", saleDate: "2026-10-02", executive: "Luis", statusRaw: "NO DESEMBOLSADO", amount: 400 },
      { niu: "15", saleDate: "2026-10-02", executive: "Luis", statusRaw: "EN ANALISIS", amount: 50 },
    ]);
    const v = ((await call("GET", "/analisis/cdc?mes=2026-10")).data.analysis as CampaignAnalysis).ventas!;
    expect(v).toMatchObject({ total: 5, aprobadas: 1, rechazadas: 1, noDesembolsadas: 2, enProceso: 1 });
    expect(v.aprobacion).toBeCloseTo(25, 6); // 1 ÷ 4 evaluadas
    expect(v.monto).toMatchObject({ rechazado: 200, noDesembolsado: 700 });
    expect(v.pcbm!.total).toMatchObject({ evaluadas: 4, aprobadas: 1, rechazadas: 1, noDesembolsadas: 2, pendientes: 1, rechazo: 25, noDesembolso: 50 });
    expect(v.rechazoPorMotivo.reduce((t, m) => t + m.value, 0)).toBe(1);
    expect(v.mensual.find((m) => m.month === "2026-10")).toMatchObject({ rechazadas: 1, noDesembolsadas: 2 });
    expect(v.porEjecutivo.find((x) => x.agent === "Luis")).toMatchObject({ rechazadas: 0, noDesembolsadas: 2 });
    // Extra: "NO APLICA" es rechazo y "NO DESEMBOLSADO", categoría propia.
    await load("extrafin:sabana", "2026-10", [
      { niu: "21", saleDate: "2026-10-01", executive: "Ana", statusRaw: "NO APLICA", amount: 100 },
      { niu: "22", saleDate: "2026-10-01", executive: "Ana", statusRaw: "NO DESEMBOLSADO", amount: 100 },
      { niu: "23", saleDate: "2026-10-01", executive: "Ana", statusRaw: "DESEMBOLSADO", amount: 100 },
    ]);
    const x = ((await call("GET", "/analisis/extrafin?mes=2026-10")).data.analysis as CampaignAnalysis).ventas!;
    expect(x).toMatchObject({ aprobadas: 1, rechazadas: 1, noDesembolsadas: 1, enProceso: 0 });
  });

  it("UPIN: la devolución cuenta como aprobada; DOMI: todas las fallidas son fallidas, con su comentario", async () => {
    await load("upin:sabana", "2026-07", [
      { niu: "31", saleDate: "2026-07-01", executive: "Ana", statusRaw: "APLICADO", amount: 100 },
      { niu: "32", saleDate: "2026-07-01", executive: "Ana", statusRaw: "DEVOLUCION", amount: 100 },
      { niu: "33", saleDate: "2026-07-01", executive: "Ana", statusRaw: "RECHAZADO", amount: 100 },
    ]);
    const u = ((await call("GET", "/analisis/upin?mes=2026-07")).data.analysis as CampaignAnalysis).ventas!;
    expect(u).toMatchObject({ aprobadas: 2, rechazadas: 1, enProceso: 0 });
    await load("domi:sabana", "2026-07", [
      { niu: "41", saleDate: "2026-07-01", executive: "Ana", statusRaw: "EXITOSA" },
      { niu: "42", saleDate: "2026-07-01", executive: "Ana", statusRaw: "FALLIDA RECUPERADA" },
      { niu: "43", saleDate: "2026-07-01", executive: "Ana", statusRaw: "FALLIDA PENDIENTE" },
      { niu: "44", saleDate: "2026-07-01", executive: "Ana", statusRaw: "FALLIDA IRRECUPERABLE", reason: "Cuenta cerrada" },
      { niu: "45", saleDate: "2026-07-01", executive: "Ana", statusRaw: "FALLIDA" },
    ]);
    const d = ((await call("GET", "/analisis/domi?mes=2026-07")).data.analysis as CampaignAnalysis).ventas!;
    expect(d).toMatchObject({ aprobadas: 1, enProceso: 0, rechazadas: 4 });
    expect(d.rechazoPorMotivo.find((m) => m.label === "Cuenta cerrada")).toMatchObject({ value: 1 });
  });

  it("pendiente de actualización en sábana: procesadas en TL que la sábana aún no trae, sin duplicar al actualizar", async () => {
    await load("seguros:sabana", "2026-05", [{ niu: "507", saleDate: "2026-05-20", executive: "Ana", statusRaw: "Activo" }]);
    await load("seguros:sabana", "2026-06", [
      { niu: "501", saleDate: "2026-06-02", executive: "Ana", statusRaw: "Activo" },
      { niu: "502", saleDate: "2026-06-03", executive: "Ana", statusRaw: "Activo" },
      { niu: "503", saleDate: "2026-06-05", executive: "Luis", statusRaw: "Activo" },
      { niu: "508", saleDate: "2026-05-28", executive: "Ana", statusRaw: "Activo" },
      { niu: "509", saleDate: "2026-05-15", executive: "Ana", statusRaw: "Activo" },
    ]);
    const tl = (niu: string, d: string, estado: string) => ({ niu, agent: "Ana", enteredAt: `${d}T09:00:00`, product: null, extra: { Fecha: d, EstadoBackoffice: estado, Nombre: `Cliente ${niu}`, Monto: 100 } });
    await load("seguros:ventas", "2026-06", [
      tl("501", "2026-06-02", "PROCESADO"),
      tl("504", "2026-06-04", "Procesada"),
      tl("505", "2026-06-10", "PROCESADO"),
      tl("506", "2026-06-10", "Sin procesar"),
      tl("507", "2026-06-03", "PROCESADO"),
      tl("508", "2026-05-28", "PROCESADO"), // vendida el mes pasado (cosecha): no es venta de TL de junio
      tl("509", "2026-06-04", "PROCESADO"), // su NIU viene en la sábana, pero como cosecha (otra venta): no cuenta como ya en sábana
    ]);
    const act = async () => ((await call("GET", "/analisis/seguros?mes=2026-06")).data.analysis as CampaignAnalysis).crm!.actualizacion;
    let a = await act();
    expect(a).toMatchObject({ corte: "2026-06-05", procesadas: 5, enSabana: 1, pendientes: 1, noAparecen: 3 });
    expect(a).toMatchObject({ dias: 4, monto: 500 }); // días con ventas: 02, 03, 04 y 10 de junio
    expect(a.lista.map((x) => [x.niu, x.situacion])).toEqual([
      ["507", "no_aparece"],
      ["504", "no_aparece"],
      ["509", "no_aparece"],
      ["505", "pendiente"],
    ]);
    expect(a.lista.find((x) => x.niu === "507")!.causa).toContain("2026-05");
    expect(a.lista.find((x) => x.niu === "504")!.causa).toBe("El banco no la reporta en la sábana");
    expect(a.lista.find((x) => x.niu === "505")!.causa).toContain("después del corte");
    expect(a.lista.find((x) => x.niu === "509")!.causa).toContain("como venta de 2026-05");
    // Llega la sábana actualizada con la 505: sale de pendientes y no se duplica.
    await load("seguros:sabana", "2026-06", [
      { niu: "501", saleDate: "2026-06-02", executive: "Ana", statusRaw: "Activo" },
      { niu: "502", saleDate: "2026-06-03", executive: "Ana", statusRaw: "Activo" },
      { niu: "503", saleDate: "2026-06-05", executive: "Luis", statusRaw: "Activo" },
      { niu: "505", saleDate: "2026-06-10", executive: "Ana", statusRaw: "Activo" },
      { niu: "508", saleDate: "2026-05-28", executive: "Ana", statusRaw: "Activo" },
      { niu: "509", saleDate: "2026-05-15", executive: "Ana", statusRaw: "Activo" },
    ]);
    a = await act();
    expect(a).toMatchObject({ corte: "2026-06-10", procesadas: 5, enSabana: 2, pendientes: 0, noAparecen: 3 });
    const v = ((await call("GET", "/analisis/seguros?mes=2026-06")).data.analysis as CampaignAnalysis).ventas!;
    expect(v.total).toBe(6);
  });

  it("validaciones de la meta", async () => {
    expect((await call("PUT", "/metas", { campaign: "tdc", month: "2026-09", salesGoal: 10, workDays: [] })).status).toBe(400);
    expect((await call("PUT", "/metas", { campaign: "tdc", month: "2026-09", salesGoal: 10, holidays: ["2026-10-01"] })).status).toBe(400);
    expect((await call("PUT", "/metas", { campaign: "tdc", month: "2026-09", salesGoal: 10, countedStatuses: "ENTREGADA" })).status).toBe(400);
    expect((await call("PUT", "/metas", { campaign: "tdc", month: "2026-09", salesGoal: -1 })).status).toBe(400);
    expect((await call("PUT", "/metas", { campaign: "xx", month: "2026-09", salesGoal: 10 })).status).toBe(400);
  });

  it("lista de agentes del mes, sin repetir", () => {
    expect(a.agentes).toEqual(["Ana", "Luis"]);
    expect(a.agente).toBeNull();
  });

  it("filtro por agente: ventas, llamadas, CRM y meta individual", async () => {
    const r = await call("GET", "/analisis/tdc?mes=2026-09&agente=Ana");
    const f = r.data.analysis as CampaignAnalysis;
    const ana = sabanaSep.filter((x) => x.executive === "Ana");
    expect(f.agente).toBe("Ana");
    expect(f.ventas!.total).toBe(ana.length);
    expect(f.ventas!.porEjecutivo.map((e) => e.agent)).toEqual(["Ana"]);
    expect(f.ventas!.porDia.reduce((s, d) => s + d.ventas, 0)).toBe(ana.length);
    expect(f.llamadas!.total).toBe(calls.filter((c) => c.agent === "Ana").length);
    expect(f.crm!.total).toBe(crm.filter((c) => c.agent === "Ana").length);
    expect(f.base!.total).toBe(a.base!.total); // la base no depende del agente
    expect(f.cumplimiento.meta).toBe(20); // meta individual: 40 ÷ 2 agentes
    expect(f.cumplimiento.ventas).toBe(ana.filter((r) => r.statusRaw === "ENTREGADA").length);
    expect(f.cumplimiento.ventasTotales).toBe(ana.length);
    expect(f.agentes).toEqual(["Ana", "Luis"]);
  });
});

describe("detalle de clientes", () => {
  const det = async (qs: string) => (await call("GET", `/analisis/tdc/detalle?mes=2026-09&${qs}`)).data as { total: number; rows: Record<string, unknown>[]; columns: { key: string }[] };

  it("ventas por estatus, clase, motivo, día y agente", async () => {
    expect((await det("fuente=ventas&estatus=RECHAZADA")).total).toBe(sabanaSep.filter((r) => r.statusRaw === "RECHAZADA").length);
    expect((await det("fuente=ventas&estatus=ENTREGADA&estatus=APROBADA")).total).toBe(sabanaSep.filter((r) => r.statusRaw === "ENTREGADA" || r.statusRaw === "APROBADA").length);
    expect((await det("fuente=ventas&clase=aprobado")).total).toBe(a.ventas!.aprobadas);
    expect((await det("fuente=ventas&motivo=Score")).total).toBe(sabanaSep.filter((r) => r.reason === "Score").length);
    const d = await det("fuente=ventas&dia=2026-09-03");
    expect(d.total).toBe(sabanaSep.filter((r) => r.saleDate === "2026-09-03").length);
    expect(d.rows.every((r) => r.sale_date === "2026-09-03")).toBe(true);
    expect((await det("fuente=ventas&agente=Luis")).total).toBe(sabanaSep.filter((r) => r.executive === "Luis").length);
    expect((await det("fuente=ventas&desde=2026-09-01&hasta=2026-09-05")).total).toBe(sabanaSep.filter((r) => r.saleDate <= "2026-09-05").length);
  });

  it("llamadas por clase y tipificación; base por perfil; búsqueda por NIU", async () => {
    expect((await det("fuente=llamadas&clase=no_contacto")).total).toBe(calls.filter((c) => c.category === "No contacto").length);
    expect((await det("fuente=llamadas&tipologia=" + encodeURIComponent("Buzon de voz"))).total).toBe(2);
    expect((await det("fuente=base&perfil=Independiente")).total).toBe(basePrimeras.filter((b) => b.profile === "Independiente").length);
    const b = await det("fuente=ventas&buscar=105");
    expect(b.rows.map((r) => r.niu)).toEqual(["105"]);
    expect((await det("fuente=ventas&buscar=" + encodeURIComponent("%"))).total).toBe(0); // comodines escapados
  });

  it("límite de filas y validaciones", async () => {
    const d = await det("fuente=ventas&limite=3");
    expect(d.rows).toHaveLength(3);
    expect(d.total).toBe(20);
    expect(d.columns[0]!.key).toBe("niu");
    expect((await call("GET", "/analisis/tdc/detalle?mes=2026-09&fuente=usuarios")).status).toBe(400);
    expect((await call("GET", "/analisis/tdc/detalle?mes=2026-09&fuente=ventas&dia=ayer")).status).toBe(400);
    expect((await det("fuente=crm&agente=Luis")).total).toBe(2);
  });
});

describe("pendientes por requisito: qué documento se pide", () => {
  it("unifica: cada cliente en una sola combinación, sin importar orden ni forma de escribir", () => {
    const u = agruparDocumentos(["Boleta y recibo", "RECIBO, boleta", "Boleta", null, "recibo"]);
    expect(u.grupos).toEqual(["Boleta + recibo", "Boleta + recibo", "Boleta", "Sin documento especificado", "recibo"]);
    expect(u.porDocumento).toEqual([
      { label: "Boleta + recibo", clientes: 2 },
      { label: "Boleta", clientes: 1 },
      { label: "recibo", clientes: 1 },
      { label: "Sin documento especificado", clientes: 1 },
    ]);
  });
  it("lista cada cliente con su documento y cuenta por documento", async () => {
    const R = "PENDIENTE POR REQUISITO";
    await load("upin:sabana", "2026-09", [
      { niu: "1", saleDate: "2026-09-02", executive: "Ana", statusRaw: "Pendiente por requisito", extra: { NOMBRE: "UNO", [R]: "DUI, Constancia de salario" } },
      { niu: "2", saleDate: "2026-09-03", executive: "Luis", statusRaw: "PENDIENTE POR REQUISITO/VENCIDOS", extra: { NOMBRE: "DOS", [R]: "constancia de  salario" } },
      { niu: "3", saleDate: "2026-08-28", executive: "Ana", statusRaw: "PENDIENTE POR REQUISITO", extra: { DOCUMENTACION: "Recibo de luz" } },
      { niu: "4", saleDate: "2026-09-04", executive: "Ana", statusRaw: "APLICADO", extra: { [R]: "DUI" } },
    ]);
    const u = (await call("GET", "/analisis/upin?mes=2026-09")).data.analysis as CampaignAnalysis;
    const r = u.ventas!.requisitos!;
    // Solo la subetapa "PENDIENTE POR REQUISITO" exacta: la de "/VENCIDOS" es otra (como en la tabla dinámica).
    expect(r.clientes.map((c) => [c.niu, c.documento, c.origen])).toEqual([
      ["3", "Recibo de luz", "cosecha"],
      ["1", "DUI, Constancia de salario", "mes"],
    ]);
    // Unificado: cada venta en un solo grupo (la combinación que debe); la suma da el total.
    expect(r.porDocumento).toEqual([
      { label: "Constancia de salario + DUI", clientes: 1 },
      { label: "Recibo de luz", clientes: 1 },
    ]);
    expect(r.porDocumento.reduce((t, d) => t + d.clientes, 0)).toBe(r.clientes.length);
    expect(r.clientes.find((c) => c.niu === "1")!.grupo).toBe("Constancia de salario + DUI");
    // Desde cuándo: la primera sábana en que venía pendiente (cargada hoy → el último día de su mes, septiembre).
    expect(r.clientes.find((c) => c.niu === "1")!.pendienteDesde).toBe("2026-09-30");
    // Si una versión anterior (cargada el 10 de septiembre) ya lo traía pendiente, desde ese día.
    await env.DB.prepare("UPDATE uploads SET created_at = ? WHERE dataset = 'upin:sabana' AND month = '2026-09'").bind(Date.UTC(2026, 8, 10, 15)).run();
    await load("upin:sabana", "2026-09", [
      { niu: "1", saleDate: "2026-09-02", executive: "Ana", statusRaw: "Pendiente por requisito", extra: { NOMBRE: "UNO", [R]: "DUI, Constancia de salario" } },
      { niu: "2", saleDate: "2026-09-03", executive: "Luis", statusRaw: "PENDIENTE POR REQUISITO/VENCIDOS", extra: { NOMBRE: "DOS", [R]: "constancia de  salario" } },
      { niu: "3", saleDate: "2026-08-28", executive: "Ana", statusRaw: "PENDIENTE POR REQUISITO", extra: { DOCUMENTACION: "Recibo de luz" } },
      { niu: "4", saleDate: "2026-09-04", executive: "Ana", statusRaw: "APLICADO", extra: { [R]: "DUI" } },
      { niu: "5", saleDate: "2026-09-20", executive: "Ana", statusRaw: "PENDIENTE POR REQUISITO", extra: { [R]: "DUI" } },
    ]);
    const r2 = ((await call("GET", "/analisis/upin?mes=2026-09")).data.analysis as CampaignAnalysis).ventas!.requisitos!;
    expect(r2.clientes.find((c) => c.niu === "1")!.pendienteDesde).toBe("2026-09-10");
    expect(r2.clientes.find((c) => c.niu === "5")!.pendienteDesde).toBe("2026-09-30");
    // Por agente: solo los de Ana.
    const ana = (await call("GET", "/analisis/upin?mes=2026-09&agente=Ana")).data.analysis as CampaignAnalysis;
    expect(ana.ventas!.requisitos!.clientes.map((c) => c.niu)).toEqual(["3", "1", "5"]);
  });
});

describe("proceso de las ventas (del mes y cosecha por separado)", () => {
  it("suma lo mismo que la sábana; evaluadas + pendientes = ventas", () => {
    const todas = [...a.ventas!.procesos.actual, ...a.ventas!.procesos.cosecha];
    expect(todas.reduce((t, r) => t + r.ventas, 0)).toBe(a.ventas!.total);
    expect(todas.reduce((t, r) => t + r.aprobadas, 0)).toBe(a.ventas!.aprobadas);
    for (const r of todas) expect(r.aprobadas + r.rechazadas + r.pendientes).toBe(r.ventas);
    // Toda la sábana de septiembre es del mes: no hay cosecha.
    expect(a.ventas!.procesos.cosecha).toEqual([]);
  });
});

describe("rango de días del mes (comparar meses al mismo corte)", () => {
  const get = async (q: string) => {
    const r = await call("GET", `/analisis/tdc?mes=2026-09${q}`);
    expect(r.status, String(r.data.error)).toBe(200);
    return r.data.analysis as CampaignAnalysis;
  };
  it("del 1 al 30 es el mes completo", async () => {
    const t = await get("&desde=1&hasta=30");
    expect(t.dias).toBe(null);
    expect(t.ventas!.total).toBe(a.ventas!.total);
    expect(t.llamadas!.total).toBe(a.llamadas!.total);
  });
  it("del 1 al 5: ventas, llamadas, CRM y cumplimiento solo con fecha hasta el día 5", async () => {
    const t = await get("&desde=1&hasta=5");
    expect(t.dias).toEqual({ desde: 1, hasta: 5, d1: "2026-09-01", d2: "2026-09-05" });
    const sab = sabanaSep.filter((r) => r.saleDate <= "2026-09-05");
    expect(t.ventas!.total).toBe(sab.length);
    expect(t.ventas!.porDia.every((d) => d.date <= "2026-09-05")).toBe(true);
    expect(t.llamadas!.total).toBe(calls.filter((c) => !c.calledAt || c.calledAt.slice(0, 10) <= "2026-09-05").length);
    expect(t.crm!.total).toBe(crm.filter((c) => c.enteredAt.slice(0, 10) <= "2026-09-05").length);
    expect(t.cumplimiento.fechaCorte! <= "2026-09-05").toBe(true);
    expect(t.cumplimiento.ventas <= a.cumplimiento.ventas).toBe(true);
    expect(t.fechas.hasta).toBe("2026-09-05");
    // La base no tiene fecha: no cambia.
    expect(t.base!.total).toBe(a.base!.total);
  });
  it("del 3 al 4: solo esos días; agosto con los mismos días para comparar", async () => {
    const t = await get("&desde=3&hasta=4");
    expect(t.ventas!.total).toBe(sabanaSep.filter((r) => r.saleDate >= "2026-09-03" && r.saleDate <= "2026-09-04").length);
    const ago = await call("GET", "/analisis/tdc?mes=2026-08&desde=15&hasta=15");
    expect((ago.data.analysis as CampaignAnalysis).ventas!.total).toBe(sabanaAgo.length);
    const ago2 = (await call("GET", "/analisis/tdc?mes=2026-08&desde=16&hasta=20")).data.analysis as CampaignAnalysis;
    expect(ago2.ventas!.total).toBe(0);
  });
  it("días inválidos se rechazan", async () => {
    expect((await call("GET", "/analisis/tdc?mes=2026-09&desde=10&hasta=2")).status).toBe(400);
    expect((await call("GET", "/analisis/tdc?mes=2026-09&desde=x")).status).toBe(400);
  });
});

describe("recorrido de la base y promedio de toques", () => {
  it("cuadran con las llamadas de la tipificación (también por agente)", async () => {
    for (const q of ["", "&agente=Ana"]) {
      const a = (await call("GET", `/analisis/tdc?mes=2026-09${q}`)).data.analysis as CampaignAnalysis;
      const b = a.base!;
      expect(b.recorridos).not.toBe(null);
      expect(b.cuadre).not.toBe(null);
      const toques = b.porCarga.reduce((t, x) => t + x.toques, 0);
      const recorridos = b.porCarga.reduce((t, x) => t + x.llamados, 0);
      // Toda llamada del archivo está en una base, fuera de base o sin NIU.
      expect(b.cuadre!.aBase + b.cuadre!.fueraDeBase + b.cuadre!.sinNiu).toBe(a.llamadas!.total);
      expect(b.cuadre!.llamadas).toBe(a.llamadas!.total);
      expect(b.cuadre!.aBase).toBe(toques);
      expect(b.recorridos).toMatchObject({ clientes: recorridos, toques });
      expect(Math.abs(b.recorridos!.promedioToques - toques / recorridos) < 1e-9).toBe(true);
      expect(Math.abs(b.recorridos!.recorrido - (recorridos / b.total) * 100) < 1e-9).toBe(true);
      for (const x of b.porCarga) expect(x.toques >= x.llamados && x.llamados <= x.nuevos).toBe(true);
      if (!q) {
        // Contra el archivo: llamadas cuyo NIU viene en alguna base del mes.
        const enBase = new Set([...basePrimeras, ...baseSegundas].map((r) => r.niu));
        expect(toques).toBe(calls.filter((c) => c.niu && enBase.has(c.niu)).length);
        expect(recorridos).toBe(new Set(calls.filter((c) => c.niu && enBase.has(c.niu)).map((c) => c.niu)).size);
        expect(b.cuadre!.sinNiu).toBe(calls.filter((c) => !c.niu).length);
      }
    }
  });
});

describe("bases adicionales", () => {
  // 8 clientes: 3 ya venían en la base de primeras (NIU 127-129) y 5 son nuevos (200-204).
  const adicional = [...["127", "128", "129"], ...Array.from({ length: 5 }, (_, i) => String(200 + i))].map((niu) => ({ niu, profile: "Nuevo" }));
  let addId = "";

  it("se suma a la original del mes en vez de reemplazarla", async () => {
    const before = ((await call("GET", "/analisis/tdc?mes=2026-09")).data.analysis as CampaignAnalysis).base!;
    const c = await call("POST", "/cargas", {
      campaign: "tdc", dataset: "tdc:base:primeras", month: "2026-09", fileName: "adicional.xlsx", fileSha256: "d".repeat(64),
      rowsTotal: adicional.length, rowsValid: adicional.length, rowsDiscarded: 0, mode: "adicional", label: "Adicional 15 sep",
    });
    expect(c.status, String(c.data.error)).toBe(201);
    addId = String(c.data.id);
    expect((await call("POST", `/cargas/${addId}/filas`, { seq: 0, rows: adicional })).status).toBe(200);
    const conf = await call("POST", `/cargas/${addId}/confirmar`, {});
    expect(conf.status).toBe(200);
    expect(conf.data.upload).toMatchObject({ isAddition: true, label: "Adicional 15 sep", isCurrent: true });

    const list = (await call("GET", "/cargas?campana=tdc")).data.uploads as { dataset: string; month: string; isCurrent: boolean; isAddition: boolean }[];
    expect(list.filter((u) => u.dataset === "tdc:base:primeras" && u.month === "2026-09" && u.isCurrent)).toHaveLength(2);

    const base = ((await call("GET", "/analisis/tdc?mes=2026-09")).data.analysis as CampaignAnalysis).base!;
    expect(base.total).toBe(before.total + 5);
    expect(base.porCarga.map((x) => [x.dataset, x.adicional])).toEqual([
      ["tdc:base:primeras", false],
      ["tdc:base:segundas", false],
      ["tdc:base:primeras", true],
    ]);
    const add = base.porCarga[2]!;
    expect(add).toMatchObject({ nombre: "Adicional 15 sep", unicos: 8, nuevos: 5, repetidos: 3, llamados: 0, ventas: 0 });
    // Las bases originales: segundas solo cuenta como nuevos los que no venían en primeras.
    expect(base.porCarga[1]).toMatchObject({ unicos: 10, nuevos: 5, repetidos: 5 });
    expect(base.porCarga[0]!.nuevos + base.porCarga[1]!.nuevos + add.nuevos).toBe(base.total);
  });

  it("ventas por base y por agente cuadran con la sábana (bases + fuera de base + cosecha = total)", async () => {
    for (const q of ["", "&agente=Ana"]) {
      const a = (await call("GET", `/analisis/tdc?mes=2026-09${q}`)).data.analysis as CampaignAnalysis;
      const b = a.base!;
      const filas = b.ventasPorAgente!;
      expect(filas.length > 0).toBe(true);
      // Total de la sábana (del mes + cosecha).
      expect(filas.reduce((t, f) => t + f.total, 0)).toBe(a.ventas!.total);
      expect(filas.reduce((t, f) => t + f.cosecha, 0)).toBe(a.ventas!.cosecha.total);
      // Cada base: la suma de sus agentes es la venta de la base.
      b.porCarga.forEach((c, k) => {
        expect(filas.reduce((t, f) => t + f.porCarga[k]!, 0)).toBe(c.ventas);
        expect(filas.reduce((t, f) => t + f.aprobadasPorCarga[k]!, 0)).toBe(c.aprobadas);
      });
      for (const f of filas) {
        expect(f.enBases).toBe(f.porCarga.reduce((t, x) => t + x, 0));
        expect(f.delMes).toBe(f.enBases + f.fueraDeBase);
        expect(f.total).toBe(f.delMes + f.cosecha);
      }
      for (const c of b.porCarga) {
        expect(c.contactabilidad).toBeCloseTo(c.llamados ? (c.contactados / c.llamados) * 100 : 0, 9);
        expect(c.conversion).toBeCloseTo(c.contactados ? (c.clientesConVenta / c.contactados) * 100 : 0, 9);
        expect(c.penetracion).toBeCloseTo(c.nuevos ? (c.clientesConVenta / c.nuevos) * 100 : 0, 9);
        expect(c.clientesConVenta <= c.ventas).toBe(true);
      }
      if (!q) {
        // Contra el archivo: ventas del mes a clientes de las bases, atribuidas a la primera base que los trajo.
        const enBase = new Set([...basePrimeras, ...baseSegundas, ...adicional].map((r) => r.niu));
        const ventasBases = sabanaSep.filter((r) => enBase.has(r.niu)).length;
        expect(b.porCarga.reduce((t, c) => t + c.ventas, 0)).toBe(ventasBases);
        expect(filas.reduce((t, f) => t + f.fueraDeBase, 0)).toBe(sabanaSep.length - ventasBases);
      }
    }
  });

  it("ventas de cada base con el consolidado (lo reportado al banco)", async () => {
    for (const q of ["", "&agente=Luis"]) {
      const a = (await call("GET", `/analisis/tdc?mes=2026-09${q}`)).data.analysis as CampaignAnalysis;
      const b = a.base!;
      // Cada cliente cuenta en la primera base que lo trajo, igual que los nuevos.
      const vistos = new Set<string>();
      const nuevosPorCarga = [[...basePrimeras], [...baseSegundas], [...adicional]].map((rows) => {
        const n = new Set(rows.map((r) => r.niu).filter((x) => !vistos.has(x)));
        n.forEach((x) => vistos.add(x));
        return n;
      });
      const deAgente = crm.filter((c) => !q || c.agent === "Luis");
      b.porCarga.forEach((c, k) => {
        const ventas = deAgente.filter((v) => nuevosPorCarga[k]!.has(v.niu));
        expect(c.consolidado).toMatchObject({ ventas: ventas.length, clientes: new Set(ventas.map((v) => v.niu)).size });
        expect(c.consolidado!.conversion).toBeCloseTo(c.contactados ? (c.consolidado!.clientes / c.contactados) * 100 : 0, 9);
        expect(c.consolidado!.penetracion).toBeCloseTo(c.nuevos ? (c.consolidado!.clientes / c.nuevos) * 100 : 0, 9);
      });
      // 555 no viene en ninguna base: no entra a ninguna.
      expect(b.porCarga.reduce((t, c) => t + c.consolidado!.ventas, 0)).toBe(deAgente.filter((v) => vistos.has(v.niu)).length);
    }
    // Sin consolidado del mes no hay columna de consolidado.
    const ago = (await call("GET", "/analisis/tdc?mes=2026-08")).data.analysis as CampaignAnalysis;
    for (const c of ago.base?.porCarga ?? []) expect(c.consolidado).toBeNull();
  });

  it("reemplazar la base original conserva las adicionales", async () => {
    await load("tdc:base:primeras", "2026-09", basePrimeras);
    const base = ((await call("GET", "/analisis/tdc?mes=2026-09")).data.analysis as CampaignAnalysis).base!;
    expect(base.porCarga.filter((x) => x.adicional)).toHaveLength(1);
    expect(base.porCarga.filter((x) => x.dataset === "tdc:base:primeras")).toHaveLength(2);
  });

  it("una adicional se puede quitar y volver a sumar", async () => {
    expect((await call("POST", `/cargas/${addId}/quitar`, {})).status).toBe(200);
    let base = ((await call("GET", "/analisis/tdc?mes=2026-09")).data.analysis as CampaignAnalysis).base!;
    expect(base.porCarga.some((x) => x.adicional)).toBe(false);
    expect((await call("POST", `/cargas/${addId}/activar`, {})).status).toBe(200);
    base = ((await call("GET", "/analisis/tdc?mes=2026-09")).data.analysis as CampaignAnalysis).base!;
    expect(base.porCarga.filter((x) => x.adicional)).toHaveLength(1);
    expect((await call("POST", `/cargas/${addId}/quitar`, {})).status).toBe(200);
  });

  it("solo las bases pueden ser adicionales", async () => {
    const c = await call("POST", "/cargas", {
      campaign: "tdc", dataset: "tdc:sabana", month: "2026-09", fileName: "x.xlsx", fileSha256: "d".repeat(64),
      rowsTotal: 1, rowsValid: 1, rowsDiscarded: 0, mode: "adicional",
    });
    expect(c.status).toBe(400);
  });
});

describe("histórico", () => {
  it("un resumen por mes, del más antiguo al más reciente", async () => {
    const r = await call("GET", "/analisis/tdc/historico");
    expect(r.status, String(r.data.error)).toBe(200);
    const meses = r.data.meses as import("@crm/core").MonthSummary[];
    expect(meses.map((m) => m.month)).toEqual(["2026-08", "2026-09"]);
    expect(meses[0]).toMatchObject({ ventas: 6, aprobadas: 4, rechazadas: 2, base: null, llamadas: null, meta: null, cumplimiento: null });
    expect(meses[1]).toMatchObject({ ventas: 20, llamadas: 8, registros: 4, unidad: "ventas", meta: 40 });
    expect(meses[1]!.contactabilidad).toBeCloseTo(50, 6);
    expect(meses[1]!.diasHabiles).toBe(22);
    // Acumulado por día: los días 1 a 10 tienen 2 ventas cada uno.
    expect(meses[1]!.acumulado.ventas).toHaveLength(30);
    expect(meses[1]!.acumulado.ventas.slice(0, 3)).toEqual([2, 4, 6]);
    expect(meses[1]!.acumulado.ventas[29]).toBe(20);
    expect(meses[0]!.acumulado.ventas[13]).toBe(0);
    expect(meses[0]!.acumulado.ventas[14]).toBe(6);
    expect(meses[1]!.hasta).toBe("2026-09-10");
  });

  it("con filtro por agente", async () => {
    const meses = (await call("GET", "/analisis/tdc/historico?agente=Ana")).data.meses as import("@crm/core").MonthSummary[];
    expect(meses.find((m) => m.month === "2026-09")!.ventas).toBe(sabanaSep.filter((r) => r.executive === "Ana").length);
    expect(meses.find((m) => m.month === "2026-08")!.ventas).toBe(6);
  });
});

describe("cosecha: la sábana del mes trae ventas de meses anteriores", () => {
  it("cuenta para la meta lo que se activó este mes, sin repetir lo que ya contó antes", async () => {
    await load("tdc:sabana", "2026-10", [
      { niu: "1", saleDate: "2026-10-01", executive: "Ana", statusRaw: "ENTREGADA" },
      { niu: "2", saleDate: "2026-10-05", executive: "Ana", statusRaw: "EN ANALISIS" },
      { niu: "3", saleDate: "2026-09-29", executive: "Luis", statusRaw: "ENTREGADA" }, // vendida en septiembre, entregada en octubre
      { niu: "4", saleDate: "2026-09-30", executive: "Ana", statusRaw: "ENTREGADA" },
      { niu: "5", saleDate: "2026-08-30", executive: "Ana", statusRaw: "ENTREGADA" },
      { niu: "100", saleDate: "2026-09-01", executive: "Luis", statusRaw: "ENTREGADA" }, // ya contó en la sábana de septiembre
    ]);
    const oct = (await call("GET", "/analisis/tdc?mes=2026-10")).data.analysis as CampaignAnalysis;
    // No es un error: no se avisa como "filas de otro mes".
    expect(oct.fechas).toEqual({ hasta: "2026-10-05", fuera: [] });
    expect(oct.ventas!.total).toBe(6);
    expect(oct.ventas!.cosecha).toMatchObject({ total: 4, porMes: [{ month: "2026-09", ventas: 3, monto: 0 }, { month: "2026-08", ventas: 1, monto: 0 }] });
    const c = oct.cumplimiento;
    expect(c.ventas).toBe(4); // 1 de octubre + 3 de cosecha; la 100 no se repite
    expect(c.cosecha).toEqual({ valor: 3, operaciones: 3, porMes: [{ month: "2026-09", valor: 2, operaciones: 2 }, { month: "2026-08", valor: 1, operaciones: 1 }] });
    expect(c.yaContadas).toEqual({ valor: 1, operaciones: 1 });
    expect(c.porAgente.find((r) => r.agent === "Luis")?.ventas).toBe(1);
    // Septiembre no cambia por la sábana de octubre.
    const sep = (await call("GET", "/analisis/tdc?mes=2026-09")).data.analysis as CampaignAnalysis;
    expect(sep.cumplimiento.yaContadas.operaciones).toBe(0);
    expect(sep.cumplimiento.ventas).toBe(a.cumplimiento.ventas);
  });
});

describe("homologación de agentes", () => {
  it("une los nombres escritos distinto en la sábana, VICI y el CRM, sin que nadie los corrija", async () => {
    const S = (niu: string, executive: string) => ({ niu, saleDate: "2026-09-10", executive, statusRaw: "APLICADA" });
    await load("cdc:sabana", "2026-09", [S("1", "MARIA JOSE LOPEZ RIVERA"), S("2", "MARIA JOSE LOPEZ RIVERA"), S("3", "JOSE MARTINES"), S("4", "O'BRIEN KARLA")]);
    await load("cdc:tipif", "2026-09", [
      { niu: "1", agent: "María López", calledAt: "2026-09-01T09:00:00", category: "Contacto efectivo positivo", tipologia: "Venta realizada" },
      { niu: "3", agent: "José Martínez", calledAt: "2026-09-01T10:00:00", category: "Contacto efectivo positivo", tipologia: "Venta realizada" },
      { niu: "5", agent: "jose martinez", calledAt: "2026-09-02T10:00:00", category: "No contacto", tipologia: "No contesta" },
      { niu: "6", agent: "Karla O'Brien", calledAt: "2026-09-02T11:00:00", category: "No contacto", tipologia: "No contesta" },
    ]);
    const r = await call("GET", "/analisis/cdc?mes=2026-09");
    expect(r.status, String(r.data.error)).toBe(200);
    const x = r.data.analysis as CampaignAnalysis;
    expect(x.agentes).toEqual(["José Martínez", "Karla O'Brien", "María Jose López Rivera"]);
    expect(x.ventas!.porEjecutivo.map((e) => [e.agent, e.ventas]).sort((p, q) => q[1] - p[1] || String(p[0]).localeCompare(String(q[0])))).toEqual([
      ["María Jose López Rivera", 2],
      ["José Martínez", 1],
      ["Karla O'Brien", 1],
    ] as [string, number][]);
    expect(x.llamadas!.porAgente.find((a) => a.agent === "José Martínez")?.llamadas).toBe(2);
    expect([...x.agentesUnidos.find((g) => g.nombre === "José Martínez")!.variantes].sort()).toEqual(["JOSE MARTINES", "José Martínez", "jose martinez"].sort());

    // El filtro y el detalle usan el nombre homologado.
    const f = (await call("GET", "/analisis/cdc?mes=2026-09&agente=" + encodeURIComponent("José Martínez"))).data.analysis as CampaignAnalysis;
    expect(f.ventas!.total).toBe(1);
    expect(f.llamadas!.total).toBe(2);
    const d = await call("GET", "/analisis/cdc/detalle?fuente=llamadas&mes=2026-09&agente=" + encodeURIComponent("José Martínez"));
    expect(d.data.total).toBe(2);
  });
});


describe("seguimiento del cliente", () => {
  it("el detalle trae nombre y teléfono (de la sábana o de la base) y la ficha junta todo", async () => {
    await load("upin:sabana", "2026-09", [{ niu: "555", saleDate: "2026-09-03", executive: "ANA RIVERA", statusRaw: "APLICADO", process: "INCREMENTO", extra: { Nombre: "Ana Pérez", Limite: 1500 } }]);
    await load("upin:base", "2026-09", [{ niu: "555", profile: "Premium", offer: "Incremento", extra: { NombreSociedad: "ANA PEREZ", TelNotificaciones: "7777-0000", Correo: "ana@correo.com", Municipio: "San Salvador" } }]);
    await load("upin:tipif", "2026-09", [{ niu: "555", agent: "Ana Rivera", calledAt: "2026-09-02T10:00:00", category: "Contacto efectivo positivo", tipologia: "Venta realizada" }]);

    const d = await call("GET", "/analisis/upin/detalle?fuente=ventas&mes=2026-09");
    expect(d.status, String(d.data.error)).toBe(200);
    expect((d.data.columns as { key: string }[]).map((c) => c.key).slice(0, 3)).toEqual(["niu", "cliente", "telefono"]);
    expect((d.data.rows as Record<string, unknown>[])[0]).toMatchObject({ niu: "555", cliente: "Ana Pérez", telefono: "7777-0000", correo: "ana@correo.com" });

    const f = await call("GET", "/clientes/555");
    expect(f.status, String(f.data.error)).toBe(200);
    expect(f.data.contacto).toMatchObject({ nombre: "Ana Pérez", telefono: "7777-0000", correo: "ana@correo.com", municipio: "San Salvador" });
    const c = (f.data.campanas as { campaign: string; ventas: { estatus: string; extra: Record<string, unknown> }[]; bases: unknown[]; llamadas: { agente: string }[] }[]).find((x) => x.campaign === "upin")!;
    expect(c.ventas[0]).toMatchObject({ estatus: "APLICADO", extra: { Nombre: "Ana Pérez", Limite: 1500 } });
    expect(c.bases).toHaveLength(1);
    expect(c.llamadas[0]!.agente).toBe("Ana Rivera");
    expect((await call("GET", "/clientes/12a")).status).toBe(400);
    // Pegado con ceros a la izquierda o espacios: es el mismo cliente; dice con qué sábana está al día.
    const pegado = await call("GET", "/clientes/" + encodeURIComponent(" 000 555 "));
    expect(pegado.data.niu).toBe("555");
    expect((pegado.data.campanas as { campaign: string; sabana: { month: string } | null }[]).find((x) => x.campaign === "upin")?.sabana?.month).toBe("2026-09");
    expect(((await call("GET", "/clientes/999999")).data.campanas as unknown[]).length).toBe(0);
  });

  it("busca por nombre (sin importar acentos ni mayúsculas) o por teléfono (con guion, espacios o el 503), y un número también como NIU", async () => {
    await load("domi:base:domi", "2026-09", [
      { niu: "180186209", profile: "P1", offer: "2", extra: { Nombre: "JOSÉ ANTONIO NÚÑEZ ROSALES", TelNotificaciones: "7406-5924" } },
      { niu: "180186210", profile: "P1", offer: "1", extra: { Nombre: "ANTONIA NUNEZ", TelNotificaciones: "2222-3333" } },
      { niu: "180186211", profile: "P2", offer: "1", extra: { Nombre: "MARIA LOPEZ", Direccion: "COLONIA JOSE NUNEZ", TelNotificaciones: "6000-1111" } },
    ]);
    const buscar = async (q: string) => (await call("GET", "/clientes/buscar?q=" + encodeURIComponent(q))).data as { tipo: string; resultados: { niu: string; nombre: string; por: string; campanas: string[] }[] };
    expect((await buscar("jose nunez")).resultados.map((r) => r.niu)).toEqual(["180186209"]); // la dirección "Colonia José Núñez" no cuenta
    expect((await buscar("Núñez")).resultados.map((r) => r.niu).sort()).toEqual(["180186209", "180186210"]);
    expect((await buscar("ana perez")).resultados).toMatchObject([{ niu: "555" }]); // también está en el CRM de TDC
    for (const tel of ["7406-5924", "(503) 7406 5924", "74065924"]) {
      expect((await buscar(tel)).resultados).toMatchObject([{ niu: "180186209", por: "telefono", nombre: "JOSÉ ANTONIO NÚÑEZ ROSALES", campanas: ["domi"] }]);
    }
    expect((await buscar("180186211")).resultados).toMatchObject([{ niu: "180186211", por: "niu" }]);
    expect((await buscar("7999-9999")).resultados).toEqual([]);
    // DUI con o sin guion, y sin el cero de adelante (en la base viene "01234567-8"; en otra, "098765432").
    await load("seguros:base", "2026-09", [
      { niu: "300100", profile: "P1", offer: "A", extra: { Nombre: "CARLA DIAZ", Dui: "01234567-8" } },
      { niu: "300101", profile: "P1", offer: "A", extra: { Nombre: "LUIS RAMOS", Dui: "098765432", Edad: 12345678 } },
    ]);
    for (const q of ["01234567-8", "012345678", "1234567-8"]) expect((await buscar(q)).resultados).toMatchObject([{ niu: "300100", por: "dui", nombre: "CARLA DIAZ" }]);
    expect((await buscar("09876543-2")).resultados).toMatchObject([{ niu: "300101", por: "dui" }]);
    // Un número que solo aparece en otra columna (no es su DUI ni su teléfono) no trae a nadie.
    expect((await buscar("1234-5678")).resultados.some((r) => r.niu === "300101")).toBe(false);
    expect((await call("GET", "/clientes/buscar?q=jo")).status).toBe(400);
  });
});

describe("evaluación PCBM (TDC)", () => {
  it("evaluadas = aprobadas + rechazadas; % sobre evaluadas; por etapa como la tabla dinámica; cuadra con las ventas", async () => {
    const E = "ETAPA PRIMARIA";
    const fila = (niu: string, d: string, st: string, etapa: string) => ({ niu, saleDate: d, executive: "Ana", statusRaw: st, extra: { [E]: etapa } });
    // La tabla dinámica de noviembre de Carlos (113 ventas), en pequeño.
    await load("tdc:sabana", "2026-07", [
      fila("9001", "2026-07-02", "ENTREGADA", "1ENTREGADA"),
      fila("9002", "2026-07-03", "EN DISTRIBUCION", "2EN DISTRIBUCION"),
      fila("9003", "2026-07-03", "SIN EMBOZO", "2EN DISTRIBUCION"),
      fila("9004", "2026-07-04", "DEVOLUCION TALK AMERICA", "2EN DISTRIBUCION"),
      fila("9005", "2026-07-04", "RECHAZADA", "3EN PCBM"),
      fila("9006", "2026-07-05", "PENDIENTE DE EVALUACION POR PCBM", "3EN PCBM"),
      fila("9007", "2026-07-05", "IMPASE EN GESTOR", "3EN PCBM"),
      fila("9008", "2026-07-06", "PENDIENTE POR REQUISITO", "6APOYO TALK AMERICAS"),
      fila("9009", "2026-06-20", "EXTRAREQUISITO", "6APOYO TALK AMERICAS"), // cosecha
    ]);
    const t = ((await call("GET", "/analisis/tdc?mes=2026-07")).data.analysis as CampaignAnalysis).ventas!.pcbm!;
    expect(t.total).toMatchObject({ ventas: 9, evaluadas: 5, aprobadas: 4, rechazadas: 1, pendientes: 4, aprobacion: 80, rechazo: 20 });
    expect(t.mes).toMatchObject({ ventas: 8, evaluadas: 5 });
    expect(t.cosecha).toMatchObject({ ventas: 1, evaluadas: 0, pendientes: 1 });
    expect(t.etapas.map((e) => [e.etapa, e.estatus, e.clase])).toEqual([
      ["1ENTREGADA", "ENTREGADA", "aprobado"],
      ["2EN DISTRIBUCION", "DEVOLUCION TALK AMERICA", "aprobado"],
      ["2EN DISTRIBUCION", "EN DISTRIBUCION", "aprobado"],
      ["2EN DISTRIBUCION", "SIN EMBOZO", "aprobado"],
      ["3EN PCBM", "IMPASE EN GESTOR", "en_proceso"],
      ["3EN PCBM", "PENDIENTE DE EVALUACION POR PCBM", "en_proceso"],
      ["3EN PCBM", "RECHAZADA", "rechazado"],
      ["6APOYO TALK AMERICAS", "EXTRAREQUISITO", "en_proceso"],
      ["6APOYO TALK AMERICAS", "PENDIENTE POR REQUISITO", "en_proceso"],
    ]);
    expect(t.etapas.reduce((a, e) => a + e.ventas, 0)).toBe(t.total.ventas);
    expect(t.total.evaluadas + t.total.pendientes).toBe(t.total.ventas);
    // Clic: las TC detrás de cada cifra.
    const det = async (q: string) => (await call("GET", `/analisis/tdc/detalle?fuente=ventas&mes=2026-07&${q}`)).data as { total: number; rows: { niu: string }[] };
    expect((await det("clase=aprobado&clase=rechazado")).total).toBe(5);
    expect((await det("clase=aprobado&clase=rechazado&origen=cosecha")).total).toBe(0);
    expect((await det("clase=en_proceso&origen=cosecha")).rows.map((r) => r.niu)).toEqual(["9009"]);
    expect((await det("etapa=2EN%20DISTRIBUCION&estatus=SIN%20EMBOZO")).rows.map((r) => r.niu)).toEqual(["9003"]);
    expect((await call("GET", "/analisis/tdc/detalle?fuente=ventas&mes=2026-07&clase=otra")).status).toBe(400);
    // Las demás campañas también traen el desglose por estatus (sin etapa primaria).
    const up = ((await call("GET", "/analisis/upin?mes=2026-09")).data.analysis as CampaignAnalysis).ventas!.pcbm!;
    expect(up.etapas.every((e) => e.etapa === "(sin etapa)")).toBe(true);
    expect(up.etapas.reduce((t, e) => t + e.ventas, 0)).toBe(up.total.ventas);
  });
});

describe("perfiles de VICI (Seguros: DAVSEGU base, DAVSEGU2 RENO-REPO)", () => {
  it("las llamadas sin NIU se buscan solo en la base de su perfil y el estatus de VICI da el resultado", async () => {
    // Base: 1 y 2. RENO-REPO: 3 y 4. El teléfono 70000001 está en las dos bases (cliente 1 y cliente 3).
    await load("seguros:base", "2026-11", [
      { niu: "9001", profile: "A", extra: { TelNotificaciones: "70000001" } },
      { niu: "9002", profile: "A", extra: { TelNotificaciones: "70000002" } },
    ]);
    const c = await call("POST", "/cargas", {
      campaign: "seguros", dataset: "seguros:base:renorepo", month: "2026-11", fileName: "RENO-REPO.xlsx", fileSha256: "e".repeat(64),
      rowsTotal: 2, rowsValid: 2, rowsDiscarded: 0, mode: "reemplazar",
    });
    expect(c.status, String(c.data.error)).toBe(201);
    expect((await call("POST", `/cargas/${c.data.id}/filas`, { seq: 0, rows: [
      { niu: "9003", profile: "B", extra: { TelTrabajo: "22000003", Celular: "70000001" } },
      { niu: "9004", profile: "B", extra: { Celular: "70000004" } },
    ] })).status).toBe(200);
    expect((await call("POST", `/cargas/${c.data.id}/confirmar`, {})).status).toBe(200);
    const llamada = (phone: string, perfil: string, status: string, niu = "", tipologia = "Sin tipificar", category = "Sin tipificar") => ({
      niu, agent: "Ana", calledAt: "2026-11-27T10:00:00", category, tipologia, phone, extra: { PerfilVici: perfil, EstadoVici: status },
    });
    await load("seguros:tipif", "2026-11", [
      llamada("70000001", "DAVSEGU", "N", "9001", "No contesta", "No contacto"), // con NIU de la base
      llamada("70000001", "DAVSEGU2", "NI"), // mismo teléfono, perfil de RENO-REPO → cliente 3, no el 1
      llamada("70000004", "DAVSEGU2", "SALE"), // → cliente 4, venta
      llamada("70000002", "DAVSEGU2", "N"), // teléfono de la base, pero el perfil es RENO-REPO → sin cliente
      llamada("70000002", "DAVSEGU", "N"), // → cliente 2
    ]);
    const a = (await call("GET", "/analisis/seguros?mes=2026-11")).data.analysis as CampaignAnalysis;
    const b = a.base!;
    const reno = b.porCarga.find((x) => x.dataset === "seguros:base:renorepo")!;
    const base = b.porCarga.find((x) => x.dataset === "seguros:base")!;
    expect(reno).toMatchObject({ llamados: 2, toques: 2, contactados: 2 });
    expect(base).toMatchObject({ llamados: 2, toques: 2, contactados: 0 });
    expect(b.cuadre).toMatchObject({ llamadas: 5, aBase: 4, sinNiu: 1, fueraDeBase: 0 });
    expect(b.cuadre!.porPerfil).toEqual([
      { perfil: "DAVSEGU2", base: "Base RENO-REPO", llamadas: 3, sinNiu: 1 },
      { perfil: "DAVSEGU", base: "Base", llamadas: 2, sinNiu: 0 },
    ]);
  });

  it("ventas por consolidado: RENO-REPO cuenta el de la base especial; el general va a la Base", async () => {
    const venta = (niu: string, fecha: string) => ({ niu, agent: "Ana", enteredAt: fecha, product: "STP", extra: {} });
    const cargar = async (fileName: string, month: string, rows: unknown[]) => {
      const c = await call("POST", "/cargas", { campaign: "seguros", dataset: "seguros:ventas", month, fileName, fileSha256: "a".repeat(64), rowsTotal: rows.length, rowsValid: rows.length, rowsDiscarded: 0 });
      expect((await call("POST", `/cargas/${c.data.id}/filas`, { seq: 0, rows })).status).toBe(200);
      expect((await call("POST", `/cargas/${c.data.id}/confirmar`, {})).status).toBe(200);
    };
    // General: 9003 (cliente de RENO-REPO, antes de que existiera el consolidado especial), 9001 (Base) y una de diciembre.
    await cargar("CONSOLIDADO SEGUROS NOVIEMBRE.xlsx", "2026-11", [venta("9003", "2026-11-26"), venta("9001", "2026-11-28"), venta("9004", "2026-12-01")]);
    // Base especial: 9001 también viene en la Base, pero la venta salió de la base especial.
    await cargar("CONSOLIDADO_BASE ESPECIAL.xlsx", "2026-11", [venta("9001", "2026-11-27"), venta("9004", "2026-11-30")]);
    const nov = ((await call("GET", "/analisis/seguros?mes=2026-11")).data.analysis as CampaignAnalysis).base!;
    expect(nov.porCarga.find((x) => x.dataset === "seguros:base:renorepo")!.consolidado).toMatchObject({ ventas: 2, clientes: 2 });
    // La Base: la del general a su cliente (9001) y la del general a un cliente de RENO-REPO (9003). La de diciembre no.
    expect(nov.porCarga.find((x) => x.dataset === "seguros:base")!.consolidado).toMatchObject({ ventas: 2, clientes: 2 });
  });
});

describe("cargar un perfil de VICI o un consolidado solo no borra lo de los otros", () => {
  async function cargar(dataset: string, month: string, fileName: string, rows: unknown[]) {
    const c = await call("POST", "/cargas", { campaign: dataset.split(":")[0], dataset, month, fileName, fileSha256: "f".repeat(64), rowsTotal: rows.length, rowsValid: rows.length, rowsDiscarded: 0 });
    expect(c.status, String(c.data.error)).toBe(201);
    expect((await call("POST", `/cargas/${c.data.id}/filas`, { seq: 0, rows })).status).toBe(200);
    expect((await call("POST", `/cargas/${c.data.id}/confirmar`, {})).status).toBe(200);
  }
  const llamada = (perfil: string, niu: string, status: string) => ({
    niu, agent: "Ana", calledAt: "2026-12-01T10:00:00", category: "Sin tipificar", tipologia: "Sin tipificar", phone: null, extra: { PerfilVici: perfil, EstadoVici: status },
  });
  const venta = (niu: string, fecha: string) => ({ niu, agent: "Ana", enteredAt: fecha, product: "STP", extra: {} });
  const total = async () => {
    const a = (await call("GET", "/analisis/seguros?mes=2026-12")).data.analysis as CampaignAnalysis;
    return { llamadas: a.llamadas?.total ?? 0, perfiles: (a.base?.cuadre?.porPerfil.map((p) => [p.perfil, p.llamadas]) ?? []).sort((x, y) => String(x[0]).localeCompare(String(y[0]))), ventas: a.crm?.total ?? 0 };
  };

  it("tipificaciones: cada perfil reemplaza solo lo suyo", async () => {
    await cargar("seguros:base:renorepo", "2026-12", "BASE RENO-REPO.xlsx", [{ niu: "9003", profile: "B", extra: { Celular: "70000001" } }]);
    await cargar("seguros:tipif", "2026-12", "TIPOLOGIAS DAVSEGU.xlsx", [llamada("DAVSEGU", "9001", "N"), llamada("DAVSEGU", "9002", "NI")]);
    await cargar("seguros:tipif", "2026-12", "TIPOLOGIAS DAVSEGU2.xlsx", [llamada("DAVSEGU2", "9003", "SALE")]);
    expect(await total()).toMatchObject({ llamadas: 3, perfiles: [["DAVSEGU", 2], ["DAVSEGU2", 1]] });
    // Llega el de DAVSEGU actualizado: DAVSEGU se reemplaza y DAVSEGU2 se queda.
    await cargar("seguros:tipif", "2026-12", "TIPOLOGIAS DAVSEGU (3).xlsx", [llamada("DAVSEGU", "9001", "N"), llamada("DAVSEGU", "9002", "NI"), llamada("DAVSEGU", "9001", "SALE")]);
    expect(await total()).toMatchObject({ llamadas: 4, perfiles: [["DAVSEGU", 3], ["DAVSEGU2", 1]] });
    // Un archivo con los dos perfiles reemplaza todo.
    await cargar("seguros:tipif", "2026-12", "TIPOLOGIAS DAVSEGUDAVSEGU2.xlsx", [llamada("DAVSEGU", "9001", "N"), llamada("DAVSEGU2", "9004", "NI")]);
    expect(await total()).toMatchObject({ llamadas: 2, perfiles: [["DAVSEGU", 1], ["DAVSEGU2", 1]] });
  });

  it("consolidados: el general y el de la base especial se suman sin repetir", async () => {
    await cargar("seguros:ventas", "2026-12", "CONSOLIDADO SEGUROS DICIEMBRE TALK AMERICAS 2026.xlsx", [venta("9001", "2026-12-01")]);
    await cargar("seguros:ventas", "2026-12", "CONSOLIDADO_BASE ESPECIAL..xlsx", [venta("9003", "2026-12-01"), venta("9004", "2026-12-01")]);
    expect((await total()).ventas).toBe(3);
    // El general actualizado: se reemplaza el general y se quedan las de la base especial.
    await cargar("seguros:ventas", "2026-12", "CONSOLIDADO SEGUROS DICIEMBRE TALK AMERICAS 2026.xlsx", [venta("9001", "2026-12-01"), venta("9002", "2026-12-02")]);
    expect((await total()).ventas).toBe(4);
    // La base especial actualizada: reemplaza solo la suya.
    await cargar("seguros:ventas", "2026-12", "CONSOLIDADO_BASE ESPECIAL.xlsx", [venta("9003", "2026-12-01"), venta("9004", "2026-12-01"), venta("9005", "2026-12-02")]);
    expect((await total()).ventas).toBe(5);
  });
});

describe("no se carga la misma base dos veces en el mes", () => {
  async function subir(dataset: string, rows: unknown[], mode?: "adicional" | "reemplazar") {
    const c = await call("POST", "/cargas", { campaign: "tdc", dataset, month: "2026-12", fileName: "base.xlsx", fileSha256: "b".repeat(64), rowsTotal: rows.length, rowsValid: rows.length, rowsDiscarded: 0, ...(mode ? { mode } : {}) });
    expect(c.status, String(c.data.error)).toBe(201);
    expect((await call("POST", `/cargas/${c.data.id}/filas`, { seq: 0, rows })).status).toBe(200);
    return call("POST", `/cargas/${c.data.id}/confirmar`, {});
  }
  const clientes = (desde: number, n: number) => Array.from({ length: n }, (_, i) => ({ niu: String(desde + i), profile: "A", extra: {} }));

  it("la base de Primeras no se puede cargar también en Segundas ni como adicional", async () => {
    expect((await subir("tdc:base:primeras", clientes(70000, 20))).status).toBe(200);
    const enSegundas = await subir("tdc:base:segundas", clientes(70000, 20));
    expect(enSegundas.status).toBe(409);
    expect(String(enSegundas.data.error)).toContain("Base Primeras Cuentas");
    expect((await subir("tdc:base:primeras", clientes(70000, 20), "adicional")).status).toBe(409);
    // Reemplazar la original con el mismo archivo sí se puede; y la de Segundas, con otros clientes, también.
    expect((await subir("tdc:base:primeras", clientes(70000, 20), "reemplazar")).status).toBe(200);
    expect((await subir("tdc:base:segundas", [...clientes(70000, 1), ...clientes(80000, 19)])).status).toBe(200);
  });
});
