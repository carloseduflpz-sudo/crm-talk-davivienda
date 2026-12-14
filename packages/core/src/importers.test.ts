/* Los 27 tipos de archivo (6 campañas × sábana, bases, VICI, CRM) con libros de Excel
   generados con datos INVENTADOS: se escriben como .xlsx real y se vuelven a leer. */
import { describe, expect, it } from "vitest";
import { XLSX, workbookFor } from "../test/libros";
import { ALL_DATASETS, type CampaignCode, type UploadKind } from "./campaigns";
import { classifySale } from "./classify";
import { PROFILES, WorkbookReader, detectDatasets, dominantMonth, normalizeRow, parseWorkbook, telefonoSV } from "./importers";

describe("lectores de Excel: los 27 tipos de archivo", () => {
  for (const ds of ALL_DATASETS) {
    it(`${ds.id} se lee, se reconoce y se normaliza`, () => {
      const reader = workbookFor(ds.id);
      const res = parseWorkbook(reader, ds.id);
      if ("error" in res) throw new Error(res.error);
      const parts = PROFILES[ds.id]!.multiSheet?.length ?? 1;
      const isVici = ds.kind === "tipif";
      // VICI conserva llamadas sin NIU; los demás descartan esa fila.
      expect(res.rows.length).toBe(isVici ? 4 * parts : 3 * parts);
      expect(res.dropped).toBe(isVici ? 0 : parts);

      // El tipo de archivo se reconoce solo, como primera opción.
      const detected = detectDatasets(reader, ds.campaign);
      expect(detected[0]?.datasetId, `${ds.id} se reconoció como ${detected.map((d) => d.datasetId).join(", ")}`).toBe(ds.id);

      const row = normalizeRow(ds.id, ds.kind as UploadKind, ds.campaign as CampaignCode, res.rows[0]!) as unknown as Record<string, unknown>;
      expect(row.niu === "12340" || (isVici && typeof row.niu === "string")).toBe(true);
      if (ds.kind === "sabana") {
        expect(typeof row.statusRaw).toBe("string");
        expect(String(row.saleDate)).toMatch(/^2026-09-\d{2}$/);
        expect(typeof row.executive).toBe("string");
      }
      if (ds.kind === "tipif") {
        expect(row.calledAt).toBe("2026-09-10T10:10:00");
        expect(row.tipologia).toBe("Venta realizada");
      }

      const dm = dominantMonth(res.rows, ds.id);
      if (PROFILES[ds.id]!.monthField) expect(dm?.month).toBe("2026-09");
    });
  }
});

describe("reglas de lectura", () => {
  it("dice qué encabezado obligatorio falta", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["NIU", "VENTA", "EJECUTIVO"], ["1", "01/09/2026", "Ana"]]), "CONSOLIDADO DE VENTAS");
    const res = parseWorkbook(new WorkbookReader(XLSX, wb as never), "tdc:sabana");
    expect("error" in res && res.error.includes("SUBETAPA")).toBe(true);
  });

  it("un archivo de otra cosa no se reconoce como nada", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["Producto", "Precio"], ["Café", 2]]), "Hoja1");
    expect(detectDatasets(new WorkbookReader(XLSX, wb as never), "tdc")).toEqual([]);
  });

  it("normaliza NIU con ceros, decimales y notación científica", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([["NIU", "Colectores que paga"], ["000123", "A"], [456.0, "B"], ["7.89e+3", "C"], ["NULL", "D"]]),
      "Domiciliaciones",
    );
    const res = parseWorkbook(new WorkbookReader(XLSX, wb as never), "domi:base:domi");
    if ("error" in res) throw new Error(res.error);
    expect(res.rows.map((r) => r.NIU)).toEqual(["123", "456", "7890"]);
    expect(res.dropped).toBe(1);
  });

  it("las fechas del banco son día/mes", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["NIU", "VENTA", "SUBETAPA", "EJECUTIVO"], ["1", "05/06/2026", "ENTREGADA", "Ana"]]), "CONSOLIDADO DE VENTAS");
    const res = parseWorkbook(new WorkbookReader(XLSX, wb as never), "tdc:sabana");
    if ("error" in res) throw new Error(res.error);
    const row = normalizeRow("tdc:sabana", "sabana", "tdc", res.rows[0]!) as { saleDate: string };
    expect(row.saleDate).toBe("2026-06-05");
  });
});

describe("DOMI: fallidas con la columna RECUPERADAS", () => {
  it("fallida + recuperada / pendiente / irrecuperable; exitosa y fallida sin dato quedan igual", () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ["NIU", "Usuarios", "COLECTOR", "FECHA", "STATUS", "RECUPERADAS"],
        ["1", "Ana", "X", "05/10/2026", "EXITOSA", ""],
        ["2", "Ana", "X", "05/10/2026", "FALLIDA", "Recuperada"],
        ["3", "Ana", "X", "05/10/2026", "FALLIDA", "PENDIENTE"],
        ["4", "Ana", "X", "05/10/2026", "Fallida", "Irrecuperable"],
        ["5", "Ana", "X", "05/10/2026", "FALLIDA", ""],
      ]),
      "TALK AMERICAS",
    );
    const res = parseWorkbook(new WorkbookReader(XLSX, wb as never), "domi:sabana");
    if ("error" in res) throw new Error(res.error);
    const st = res.rows.map((r) => (normalizeRow("domi:sabana", "sabana", "domi", r) as { statusRaw: string }).statusRaw);
    expect(st).toEqual(["EXITOSA", "FALLIDA RECUPERADA", "FALLIDA PENDIENTE", "FALLIDA IRRECUPERABLE", "FALLIDA"]);
    // Todas las fallidas son fallidas (el rechazo de DOMI); la columna solo las separa por dentro.
    expect(st.map((x) => classifySale("domi", x))).toEqual(["aprobado", "rechazado", "rechazado", "rechazado", "rechazado"]);
    expect(classifySale("upin", "DEVOLUCION")).toBe("aprobado");
    expect(classifySale("upin", "Devolución")).toBe("aprobado");
    expect(classifySale("upin", "NO SE HA GENERADO CONTRATO")).toBe("aprobado");
    expect(classifySale("upin", "En Proceso")).toBe("aprobado");
    expect(classifySale("upin", "PENDIENTE EVALUACIÓN")).toBe("en_proceso");
  });
});

describe("teléfono de las llamadas", () => {
  it("deja los últimos 8 dígitos, venga como venga", () => {
    expect(telefonoSV("(503) 7406-5924")).toBe("74065924");
    expect(telefonoSV(50374065924)).toBe("74065924");
    expect(telefonoSV(74065924)).toBe("74065924");
    expect(telefonoSV("123")).toBeNull();
    expect(telefonoSV(null)).toBeNull();
  });
});

describe("sábana de UPIN de diciembre 2026: hojas en singular", () => {
  it("lee INCREMENTO (NIU en la columna n) y UPGRADE (NIU en la columna NIU)", () => {
    const enc = (niu: string) => [niu, "FECHA", "EJECUTIVO", "NOMBRE DE CLIENTE", "STATUS TALK AMERICA"];
    const filas = (niu: string) => [[], [], enc(niu), [35880261, 46360, "SARA", "YESENIA", "APLICADO"], [29748658, 46361, "LIZZETTE", "LIGIA", "APROBADO"]];
    const hojas = new Map<string, unknown[][]>([["RESUMEN", [["DIAS HABILES TRANSCURRIDOS", 8]]], ["INCREMENTO", filas("n")], ["UPGRADE", filas("NIU")]]);
    const reader = WorkbookReader.desdeFilas([...hojas.keys()], hojas, XLSX);
    expect(detectDatasets(reader, "upin")[0]?.datasetId).toBe("upin:sabana");
    const res = parseWorkbook(reader, "upin:sabana");
    if ("error" in res) throw new Error(res.error);
    expect(res.rows.length).toBe(4);
    const rows = res.rows.map((r) => normalizeRow("upin:sabana", "sabana", "upin", r) as unknown as Record<string, unknown>);
    expect(rows.map((r) => [r.niu, r.process])).toEqual([["35880261", "INCREMENTO"], ["29748658", "INCREMENTO"], ["35880261", "UPGRADE"], ["29748658", "UPGRADE"]]);
    expect(rows[0]!.saleDate).toBe("2026-12-04");
  });
});
