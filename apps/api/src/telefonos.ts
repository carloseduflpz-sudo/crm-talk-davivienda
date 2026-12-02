/* Llamadas sin NIU → su cliente, por el teléfono marcado.
   En VICI más de la mitad de las llamadas vienen sin id del cliente: las que el marcador hizo y no
   llegaron a un agente ("Sin asignar a un agente"), las que quedaron sin tipificar y parte del
   "No contacto". Sin NIU no cuentan como cliente recorrido ni entran a la gráfica de contacto.
   El teléfono sí viene siempre, así que se busca de quién es:
   1. otra llamada del mismo archivo, al mismo teléfono, que sí trae el NIU;
   2. si no, las columnas de teléfono o celular de las bases vigentes del mes.
   Corre solo al confirmar unas tipificaciones o una base; nadie tiene que hacer nada. */
import { getCampaign, isCampaignCode } from "@crm/core";
import type { Env } from "./env";

/** Quita lo que no es dígito (SQLite no tiene expresiones regulares) y deja los últimos 8. */
const limpio = (v: string) => `replace(replace(replace(replace(replace(replace(replace(replace(${v}, ' ', ''), '-', ''), '(', ''), ')', ''), '+', ''), '.', ''), '/', ''), char(160), '')`;

/** Saca (una sola vez por base) los teléfonos de las columnas de teléfono/celular de la base. */
async function telefonosDeBase(env: Env, uploadId: string): Promise<void> {
  const listo = await env.DB.prepare("SELECT 1 AS x FROM base_phones_listas WHERE upload_id = ?").bind(uploadId).first();
  if (listo) return;
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO base_phones (upload_id, niu, phone)
       SELECT upload_id, niu, substr(d, -8) FROM (
         SELECT b.upload_id, b.niu, ${limpio("CASE j.type WHEN 'real' THEN CAST(CAST(j.value AS INTEGER) AS TEXT) ELSE CAST(j.value AS TEXT) END")} AS d
           FROM base_records b, json_each(b.extra) j
          WHERE b.upload_id = ? AND b.extra IS NOT NULL AND j.type IN ('text', 'integer', 'real')
            AND (lower(j.key) LIKE '%tel%' OR lower(j.key) LIKE '%cel%' OR lower(j.key) LIKE '%movil%' OR lower(j.key) LIKE '%móvil%' OR lower(j.key) LIKE '%phone%'))
        WHERE length(d) BETWEEN 8 AND 12 AND d NOT GLOB '*[^0-9]*'`,
    ).bind(uploadId),
    env.DB.prepare("INSERT OR IGNORE INTO base_phones_listas (upload_id) VALUES (?)").bind(uploadId),
  ]);
}

/** Perfil de VICI → bases donde se trabaja (según campaigns.ts). */
function perfilesDeBases(campaign: string, bases: { id: string; dataset: string }[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  if (!isCampaignCode(campaign)) return m;
  for (const ds of getCampaign(campaign).datasets)
    for (const p of ds.perfilesVici ?? []) m.set(p.toUpperCase(), bases.filter((b) => b.dataset === ds.id).map((b) => b.id));
  return m;
}

/** Une a su cliente las llamadas sin NIU de las tipificaciones vigentes de una campaña y mes. Devuelve cuántas unió.
    Si la campaña trabaja cada base en su propio perfil de VICI, las llamadas de ese perfil se buscan solo en su base
    (y en otras llamadas del mismo perfil): un teléfono que se repite en otra base no las cambia de base. */
export async function unirLlamadasPorTelefono(env: Env, campaign: string, month: string): Promise<number> {
  const { results } = await env.DB.prepare("SELECT id, kind, dataset FROM uploads WHERE campaign = ? AND month = ? AND is_current = 1 AND kind IN ('tipif', 'base')")
    .bind(campaign, month)
    .all<{ id: string; kind: string; dataset: string }>();
  const tipif = results.find((u) => u.kind === "tipif");
  if (!tipif) return 0;
  const baseRows = results.filter((u) => u.kind === "base");
  const bases = baseRows.map((u) => u.id);
  for (const id of bases) await telefonosDeBase(env, id);
  const sinNiu = env.DB.prepare("SELECT COUNT(*) AS n FROM calls WHERE upload_id = ? AND niu = ''").bind(tipif.id);
  const antes = Number((await sinNiu.first<{ n: number }>())?.n ?? 0);
  if (!antes) return 0;
  const perfil = "UPPER(COALESCE(json_extract(calls.extra, '$.PerfilVici'), ''))";
  const unir = (ids: string[], filtro: string, args: unknown[], mismoPerfil: boolean) => {
    const inBases = ids.length ? `SELECT p.niu FROM base_phones p WHERE p.phone = calls.phone AND p.upload_id IN (${ids.map(() => "?").join(", ")}) LIMIT 1` : "SELECT NULL";
    const otra = mismoPerfil ? ` AND UPPER(COALESCE(json_extract(c2.extra, '$.PerfilVici'), '')) = ${perfil}` : "";
    return env.DB.prepare(
      `UPDATE calls SET niu = COALESCE(
          (SELECT c2.niu FROM calls c2 WHERE c2.upload_id = ? AND c2.phone = calls.phone AND c2.niu <> ''${otra} LIMIT 1),
          (${inBases}),
          '')
        WHERE upload_id = ? AND niu = '' AND phone IS NOT NULL${filtro}`,
    ).bind(tipif.id, ...ids, tipif.id, ...args);
  };
  const porPerfil = perfilesDeBases(campaign, baseRows);
  const perfiles = [...porPerfil.keys()];
  const stmts = perfiles.map((p) => unir(porPerfil.get(p)!, ` AND ${perfil} = ?`, [p], true));
  // El resto (sin perfil o con un perfil que no es de ninguna base): en todas las bases, como siempre.
  stmts.push(unir(bases, perfiles.length ? ` AND ${perfil} NOT IN (${perfiles.map(() => "?").join(", ")})` : "", perfiles, false));
  await env.DB.batch(stmts);
  const despues = Number((await sinNiu.first<{ n: number }>())?.n ?? 0);
  return antes - despues;
}
