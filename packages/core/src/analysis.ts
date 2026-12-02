/* Forma de la respuesta de /api/analisis: compartida por la API y las pantallas. */
import type { SaleClass } from "./classify";

export interface Count {
  label: string;
  value: number;
}

export interface SalesAgentRow {
  agent: string;
  ventas: number;
  aprobadas: number;
  rechazadas: number;
  noDesembolsadas: number;
  /** aprobadas ÷ evaluadas (aprobadas + rechazadas + no desembolsadas), en %. */
  aprobacion: number;
  /** Suma del monto de la sábana (CDC, Extra, UPIN traen monto) y de lo aprobado. */
  monto: number;
  montoAprobado: number;
}

/**
 * Evaluación PCBM: evaluadas = ya pasaron por PCBM (aprobadas + rechazadas); pendientes = aún sin resolver.
 * % de aprobación y de rechazo sobre las evaluadas. Cuadre: ventas = evaluadas + pendientes.
 */
export interface PcbmRow {
  ventas: number;
  evaluadas: number;
  aprobadas: number;
  rechazadas: number;
  noDesembolsadas: number;
  pendientes: number;
  aprobacion: number;
  rechazo: number;
  noDesembolso: number;
}

/** Ventas en un proceso del banco: evaluadas = aprobadas + rechazadas; pendientes = siguen en proceso. */
export interface ProcesoRow {
  proceso: string;
  ventas: number;
  aprobadas: number;
  rechazadas: number;
  noDesembolsadas: number;
  pendientes: number;
  monto: number;
  montoAprobado: number;
}

export interface MonthlySalesRow {
  month: string;
  ventas: number;
  aprobadas: number;
  rechazadas: number;
  noDesembolsadas: number;
  enProceso: number;
  aprobacion: number;
  monto: number;
  montoAprobado: number;
}

export interface CallAgentRow {
  agent: string;
  llamadas: number;
  /** Clientes (NIU) distintos que llamó. */
  registros: number;
  efectivos: number;
  ventas: number;
  noContacto: number;
  /** efectivos ÷ llamadas, en %. */
  contactabilidad: number;
}

export interface ProfileRow {
  profile: string;
  base: number;
  conVenta: number;
  aprobadas: number;
  rechazadas: number;
  /** conVenta ÷ base, en %. */
  penetracion: number;
}

export interface CampaignAnalysis {
  campaign: string;
  month: string | null;
  /** Meses con al menos un archivo vigente, del más reciente al más antiguo. */
  months: string[];
  /** Agente por el que está filtrado el análisis (null = todos). La base no depende del agente. */
  agente: string | null;
  /** Agentes que aparecen en la sábana, VICI o el CRM del mes (para el filtro). */
  /** Rango de días del mes que se está viendo (null = el mes completo). */
  dias: null | { desde: number; hasta: number; d1: string; d2: string };
  agentes: string[];
  /** Agentes cuyo nombre viene escrito de varias formas y la herramienta unió solo. */
  agentesUnidos: { nombre: string; variantes: string[] }[];
  /** Archivos vigentes del mes elegido, por tipo. */
  loaded: { dataset: string; kind: string; rows: number; version: number; createdAt: number; createdBy: string }[];
  /** Fechas de los datos del mes: hasta qué día llegan y si algún archivo trae filas con fecha de otro mes. */
  fechas: {
    /** Último día con datos dentro del mes (sábana, tipificaciones o CRM). */
    hasta: string | null;
    fuera: { kind: "sabana" | "tipif" | "ventas"; filas: number; meses: string[] }[];
  };

  ventas: null | {
    total: number;
    aprobadas: number;
    rechazadas: number;
    /** CDC y Extra: evaluadas que no se desembolsaron (aparte del rechazo). */
    noDesembolsadas: number;
    /** DOMI, columna RECUPERADAS: recuperadas (ya vienen como exitosas) e irrecuperables (fallidas). */
    recuperacion?: { recuperadas: number; irrecuperables: number };
    enProceso: number;
    aprobacion: number;
    /** Montos en dólares (0 si la sábana no trae monto). */
    monto: { total: number; aprobado: number; rechazado: number; noDesembolsado: number; enProceso: number };
    porEstatus: (Count & { class: string; monto: number })[];
    porEjecutivo: SalesAgentRow[];
    rechazoPorMotivo: (Count & { monto: number })[];
    porDia: { date: string; ventas: number; aprobadas: number; monto: number; montoAprobado: number }[];
    porProceso: Count[];
    mensual: MonthlySalesRow[];
    /** Cosecha: ventas de meses anteriores que trae la sábana de este mes (por fecha de venta). */
    cosecha: { total: number; monto: number; porMes: { month: string; ventas: number; monto: number }[] };
    /** En qué proceso va cada venta, por separado las del mes (actual) y las de meses anteriores (cosecha). */
    procesos: { actual: ProcesoRow[]; cosecha: ProcesoRow[] };
    /** Evaluadas, aprobadas, rechazadas y pendientes del mes, de la cosecha y total, con el desglose por estatus (y etapa primaria en TC). */
    pcbm: null | {
      mes: PcbmRow;
      cosecha: PcbmRow;
      total: PcbmRow;
      /** Como la tabla dinámica de la sábana: etapa primaria, subetapa, cómo cuenta y cuántas (y de ellas, cosecha). */
      etapas: { etapa: string; estatus: string; clase: SaleClass; ventas: number; cosecha: number }[];
    };
    /** Ventas pendientes por requisito: qué documento se le pide a cada cliente (null si no hay). */
    requisitos: null | {
      /** Ventas pendientes por combinación de documentos (cada una cuenta una sola vez: suma el total). */
      porDocumento: { label: string; clientes: number }[];
      clientes: {
        niu: string;
        nombre: string | null;
        fecha: string | null;
        agente: string;
        estatus: string;
        /** Lo que dice "PENDIENTE POR REQUISITO" (o, si viene vacío, "DOCUMENTACION"). */
        documento: string | null;
        documentacion: string | null;
        observacion: string | null;
        origen: "mes" | "cosecha";
        /** Primera sábana cargada en que ya venía pendiente por requisito (AAAA-MM-DD). Los días se cuentan hasta hoy. */
        pendienteDesde: string | null;
        /** "CONTADOR DIAS" de la sábana (días en proceso según el banco), si viene. */
        diasBanco: number | null;
        /** Combinación de documentos que debe (p. ej. "Boleta + Recibo"): el grupo en que cuenta, una sola vez. */
        grupo: string;
      }[];
    };
  };

  base: null | {
    total: number;
    /** Clientes de la base con venta en la sábana del mes (cruce por NIU); null si no hay sábana. */
    ventasEnBase: number | null;
    /** Cada carga de base vigente del mes: la original y las adicionales, en orden de llegada.
        Los clientes que se repiten se atribuyen a la primera base que los trajo. */
    porCarga: {
      uploadId: string;
      dataset: string;
      adicional: boolean;
      nombre: string | null;
      llegada: number;
      registros: number;
      unicos: number;
      /** Clientes que no venían en una base anterior del mes. */
      nuevos: number;
      repetidos: number;
      /** De los clientes nuevos: cuántos se llamaron, cuántos tuvieron contacto efectivo y cuántos compraron. */
      llamados: number;
      /** Recorrido de la base: clientes nuevos llamados ÷ clientes nuevos, en %. */
      recorrido: number;
      /** Toques: llamadas de la tipificación a esos clientes; promedio = toques ÷ clientes llamados. */
      toques: number;
      promedioToques: number;
      contactados: number;
      /** Contactados ÷ clientes llamados, en %. */
      contactabilidad: number;
      /** Ventas de la sábana vendidas en el mes (sin cosecha) a los clientes nuevos de esta base. */
      ventas: number;
      aprobadas: number;
      /** Clientes nuevos de esta base con venta del mes en la sábana. */
      clientesConVenta: number;
      /** Clientes con venta ÷ contactados, en %. */
      conversion: number;
      /** Clientes con venta ÷ clientes nuevos, en %. */
      penetracion: number;
      /** Ventas del consolidado del mes (lo reportado al banco) a los clientes nuevos de esta base.
          Conversión y penetración con los clientes del consolidado. Null sin consolidado cargado. */
      consolidado: null | {
        ventas: number;
        clientes: number;
        conversion: number;
        penetracion: number;
        /** Ventas del consolidado de cada mes a los clientes de esta base: desde el mes anterior (si esta misma base también
            se cargó ese mes) hasta el último consolidado cargado. */
        porMes: { month: string; ventas: number }[];
      };
    }[];
    /** Ventas de la sábana por agente: por base (orden de porCarga), fuera de base y cosecha. Null sin sábana. */
    ventasPorAgente: null | {
      agente: string;
      porCarga: number[];
      aprobadasPorCarga: number[];
      enBases: number;
      fueraDeBase: number;
      delMes: number;
      cosecha: number;
      total: number;
    }[];
    /** Todas las bases juntas (null sin tipificación del mes): clientes recorridos, % de la base, toques y promedio. */
    recorridos: null | { clientes: number; recorrido: number; toques: number; promedioToques: number };
    /** Cuadre con la tipificación: llamadas del archivo = a clientes de las bases + a clientes fuera de base + sin NIU. */
    cuadre: null | {
      llamadas: number;
      aBase: number;
      fueraDeBase: number;
      clientesFuera: number;
      sinNiu: number;
      /** Llamadas por perfil de VICI, con la base que se trabaja en ese perfil y cuántas quedaron sin cliente. Vacío si el archivo no trae perfil. */
      porPerfil: { perfil: string; base: string | null; llamadas: number; sinNiu: number }[];
    };
    porArchivo: { dataset: string; registros: number; unicos: number }[];
    porPerfil: ProfileRow[];
    historial: { month: string; dataset: string; unicos: number }[];
  };

  llamadas: null | {
    total: number;
    registros: number;
    efectivos: number;
    contactabilidad: number;
    /** Regla vigente para "contacto efectivo". */
    reglaContacto: "con_no_efectivo" | "sin_no_efectivo";
    porClase: Count[];
    porAgente: CallAgentRow[];
    tipologias: (Count & { class: string })[];
    /** Contacto efectivo negativo por tipificación y subtipología (el motivo): llamadas y clientes distintos. */
    motivosNegativo: { tipologia: string; subtipologia: string; llamadas: number; clientes: number }[];
    porDia: { date: string; llamadas: number; efectivos: number }[];
    intentos: { intentos: string; clientes: number }[];
    primerContacto: number;
    seguimiento: number;
    ventasPrimerIntento: number;
    ventasRellamado: number;
    /** Clientes de la base con venta en la sábana (por NIU) ÷ base del mes, en %. Null sin base o sin sábana. */
    penetracion: number | null;
    ventasUnicas: number;
  };

  crm: null | {
    total: number;
    conEstatusBanco: number | null;
    porAgente: Count[];
    /** Ventas ingresadas por día de ingreso: todas, y de ellas las procesadas y las no procesadas por backoffice. */
    porDia: { date: string; ventas: number; monto: number; procesadas: number; noProcesadas: number }[];
    /**
     * Pendiente de actualización en sábana: ventas procesadas en TL (ya reportadas al banco) que la sábana
     * vigente todavía no trae. Cuando llega una sábana nueva con esas ventas, salen solas de aquí (no se duplican).
     */
    actualizacion: {
      /** Último día con ventas en la sábana del mes; null si no hay sábana. */
      corte: string | null;
      procesadas: number;
      /** Monto de las procesadas (columna monto de TL; 0 si no trae). */
      monto: number;
      /** Días con ventas procesadas ingresadas (para el promedio diario). */
      dias: number;
      enSabana: number;
      /** Vendidas después del corte: la sábana todavía no llega a esa fecha. */
      pendientes: number;
      /** Vendidas hasta el corte y que la sábana no trae: hay que revisar por qué. */
      noAparecen: number;
      lista: {
        niu: string;
        cliente: string | null;
        agente: string;
        fecha: string | null;
        estado: string | null;
        situacion: "pendiente" | "no_aparece";
        causa: string | null;
      }[];
    };
  };

  cumplimiento: {
    meta: number | null;
    agentes: number | null;
    metaPorAgente: number | null;
    /** "ventas" = se mide en número de ventas; "monto" = en dólares (CDC y Extra). */
    unidad: "ventas" | "monto";
    /** Lo que cuenta para la meta (solo los estatus de `config.estatus`): ventas o dólares según `unidad`. */
    ventas: number;
    /** Lo mismo con todas las ventas de la sábana del mes, cuenten o no. */
    ventasTotales: number;
    /** Número de ventas que cuentan y total de la sábana (útil cuando la meta es en dólares). */
    operaciones: number;
    operacionesTotales: number;
    aprobadas: number;
    avance: number | null;
    faltan: number | null;
    /** Último día con ventas en la sábana, o el corte del banco si va más adelante: hasta ahí se mide el avance. */
    fechaCorte: string | null;
    /** true si el corte sale de los "Días transcurridos" de la hoja RESUMEN de la sábana. */
    corteBanco: boolean;
    /** Ventas del mes con fecha posterior al día en que se cargó la sábana (fechas mal escritas): no mueven el corte. */
    fechasPosteriores: { filas: number; hasta: string } | null;
    /** Días hábiles transcurridos hasta la fecha de corte (incluida). */
    diaDelMes: number;
    /** Días hábiles del mes. */
    diasDelMes: number;
    diasRestantes: number;
    /** Ventas (o dólares) por día hábil. */
    ritmoDiario: number;
    proyeccion: number;
    ritmoNecesario: number | null;
    /** Meta MTD: lo que se esperaba llevar a la fecha de corte, repartiendo la meta por días hábiles. */
    esperado: number | null;
    /** Cumplimiento MTD: ventas ÷ meta MTD, en %. */
    avanceMTD: number | null;
    /**
     * Cosecha: de lo que cuenta para la meta, lo vendido en meses anteriores que el banco entregó, aplicó
     * o activó en este mes (ventas o dólares según `unidad`, y número de operaciones).
     */
    cosecha: { valor: number; operaciones: number; porMes: { month: string; valor: number; operaciones: number }[] };
    /** Ventas que ya contaron para la meta de un mes anterior: aparecen otra vez en la sábana pero no se repiten. */
    yaContadas: { valor: number; operaciones: number };
    porAgente: {
      agent: string;
      ventas: number;
      total: number;
      operaciones: number;
      aprobadas: number;
      /** Meta del mes del agente (meta ÷ HC). */
      meta: number | null;
      gap: number | null;
      avance: number | null;
      /** Meta MTD del agente y su cumplimiento a la fecha de corte. */
      metaMTD: number | null;
      gapMTD: number | null;
      avanceMTD: number | null;
    }[];
    /** Configuración de la meta del mes (o la sugerida si aún no hay meta). */
    config: {
      /** Estatus de la sábana que cuentan para la meta. */
      estatus: string[];
      /** true si se usa la regla por defecto (no se ha elegido a mano). */
      estatusPorDefecto: boolean;
      /** Días de la semana que se trabajan (0 = domingo … 6 = sábado). */
      diasSemana: number[];
      feriados: string[];
    };
    /** Estatus de la sábana del mes, con cuántas ventas tiene cada uno y si cuenta. */
    estatusDisponibles: { label: string; value: number; monto: number; cuenta: boolean }[];
    feriadosSugeridos: { date: string; name: string }[];
  };
}

/** Resumen de un mes para la pestaña Histórico (todos los meses con archivos vigentes). */
export interface MonthSummary {
  month: string;
  /** Ventas de la sábana (null si ese mes no tiene sábana). */
  ventas: number | null;
  aprobadas: number | null;
  rechazadas: number | null;
  noDesembolsadas: number | null;
  aprobacion: number | null;
  monto: number | null;
  montoAprobado: number | null;
  /** Clientes únicos de la base (original + adicionales) y cuántas bases adicionales hubo. */
  base: number | null;
  adicionales: number;
  llamadas: number | null;
  registros: number | null;
  contactabilidad: number | null;
  ventasVici: number | null;
  penetracion: number | null;
  /** Meta del mes y lo que cuenta para ella (ventas o dólares según la campaña). */
  unidad: "ventas" | "monto";
  meta: number | null;
  logrado: number | null;
  cumplimiento: number | null;
  diasHabiles: number;
  /** Último día con datos dentro del mes (null si no hay archivos con fecha). */
  hasta: string | null;
  /** Ventas y monto de la sábana acumulados día a día (posición 0 = día 1): para comparar meses al mismo día. */
  acumulado: { ventas: number[]; monto: number[] };
  /** Mes cerrado con meta y resultado del Excel de cumplimientos oficial (meta, logrado y cumplimiento salen de ahí). */
  oficial?: boolean;
  /** Lo que da la sábana cargada (para compararlo con el resultado oficial). */
  logradoSabana?: number | null;
}

