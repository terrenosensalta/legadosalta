// Crea el pago de Mercado Pago (Checkout Pro) para la bolsa de legadosalta.com.ar.
// La tienda manda solo ids, correas y cantidades: los precios salen del CATALOGO de abajo.
// Secretos necesarios en Supabase: MP_ACCESS_TOKEN.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const SITE_URL = "https://legadosalta.com.ar";
const ALLOWED_ORIGINS = [
  "https://legadosalta.com.ar",
  "https://www.legadosalta.com.ar",
  "https://terrenosensalta.github.io",
];
const FUNCTIONS_URL = `${Deno.env.get("SUPABASE_URL")}/functions/v1`;

// IMPORTANTE: si cambiás un precio en index.html, cambialo también acá.
const CATALOGO: Record<string, { titulo: string; precio: number; imagen: string }> = {
  "suela-marinera": { titulo: "Marinera Suela Patinada", precio: 185000, imagen: "assets/cartera-1.webp" },
  "tote-trenzada-oro": { titulo: "Tote Trenzada Chocolate & Oro", precio: 210000, imagen: "assets/cartera-2.webp" },
  "marinera-noir-tachas": { titulo: "Marinera Noir con Tachas", precio: 195000, imagen: "assets/cartera-3.webp" },
  "marinera-bosque-borla": { titulo: "Marinera Bosque con Borla", precio: 190000, imagen: "assets/cartera-4.webp" },
  "bandolera-eslabones-oro": { titulo: "Mini Bandolera Eslabones & Cadena Oro", precio: 155000, imagen: "assets/cartera-5.webp" },
  "bandolera-flor-cuero": { titulo: "Bandolera Flor de Cuero & Galón", precio: 172000, imagen: "assets/cartera-6.webp" },
  "bandolera-bicolor-noche": { titulo: "Bandolera Bicolor Noche & Habano", precio: 168000, imagen: "assets/cartera-7.webp" },
  "mini-marinera-croco": { titulo: "Mini Marinera Croco Nocturno", precio: 165000, imagen: "assets/cartera-8.webp" },
  "bandolera-indigo-eslabones": { titulo: "Bandolera Índigo con Correa de Eslabones", precio: 175000, imagen: "assets/cartera-9.webp" },
  "morral-bicolor-tierra-vison": { titulo: "Morral Bicolor Tierra & Visón", precio: 198000, imagen: "assets/cartera-10.webp" },
};
const FORMATOS = ["Clásica", "Galón", "Doble"];
const MAX_UNIDADES = 5;
const MAX_CUOTAS = 6;

function corsHeaders(origin: string | null): Record<string, string> {
  const allowed = origin && (ALLOWED_ORIGINS.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));
  return {
    "Access-Control-Allow-Origin": allowed ? origin! : ALLOWED_ORIGINS[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Vary": "Origin",
  };
}

function texto(v: unknown, max: number): string {
  return typeof v === "string" ? v.replace(/<[^>]*>/g, "").trim().slice(0, max) : "";
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get("origin"));
  const responder = (status: number, data: unknown) =>
    new Response(JSON.stringify(data), { status, headers: { ...cors, "Content-Type": "application/json" } });

  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return responder(405, { error: "Método no permitido." });

  const token = Deno.env.get("MP_ACCESS_TOKEN");
  if (!token) {
    console.error("Falta el secreto MP_ACCESS_TOKEN");
    return responder(503, { error: "El pago online todavía no está habilitado." });
  }

  let entrada: Record<string, unknown>;
  try {
    entrada = await req.json();
  } catch {
    return responder(400, { error: "Pedido inválido." });
  }

  const lista = Array.isArray(entrada.items) ? entrada.items.slice(0, 30) : [];
  if (lista.length === 0) return responder(400, { error: "La bolsa está vacía." });

  const items = [];
  let total = 0;
  for (const it of lista as Array<Record<string, unknown>>) {
    const id = String(it?.id ?? "");
    const formato = String(it?.format ?? "");
    const qty = Number(it?.qty ?? 0);
    const pieza = CATALOGO[id];
    if (!pieza || !FORMATOS.includes(formato) || !Number.isInteger(qty) || qty < 1 || qty > MAX_UNIDADES) {
      return responder(400, { error: "Una de las piezas de tu bolsa ya no está disponible. Actualizá la página e intentá de nuevo." });
    }
    items.push({
      id: `${id}__${formato}`,
      title: `${pieza.titulo} — Correa ${formato}`,
      description: "Marroquinería de autor en cuero, hecha a mano en Salta",
      picture_url: `${SITE_URL}/${pieza.imagen}`,
      category_id: "fashion",
      quantity: qty,
      currency_id: "ARS",
      unit_price: pieza.precio,
    });
    total += pieza.precio * qty;
  }

  const codigoIn = String(entrada.codigo ?? "");
  const codigo = /^LS-[A-Z0-9]{4,24}$/.test(codigoIn) ? codigoIn : `LS-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const nombre = texto(entrada.nombre, 80);
  const [first, ...rest] = nombre.split(/\s+/);

  const preferencia = {
    items,
    payer: nombre ? { name: first, surname: rest.join(" ") } : undefined,
    external_reference: codigo,
    statement_descriptor: "LEGADO SALTA",
    back_urls: {
      success: `${SITE_URL}/?pago=exito`,
      pending: `${SITE_URL}/?pago=pendiente`,
      failure: `${SITE_URL}/?pago=error`,
    },
    auto_return: "approved",
    payment_methods: { installments: MAX_CUOTAS },
    notification_url: `${FUNCTIONS_URL}/mp-webhook`,
    expires: true,
    expiration_date_to: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
    metadata: {
      pedido: codigo,
      destino: texto(entrada.destino, 160),
      regalo: entrada.regalo === true,
      nota: texto(entrada.nota, 400),
    },
  };

  const res = await fetch("https://api.mercadopago.com/checkout/preferences", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      "X-Idempotency-Key": crypto.randomUUID(),
    },
    body: JSON.stringify(preferencia),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.init_point) {
    console.error("Error de Mercado Pago", res.status, JSON.stringify(data));
    return responder(502, { error: "Mercado Pago no respondió como esperábamos." });
  }

  console.log(`Preferencia ${data.id} para ${codigo} por $${total}`);
  return responder(200, { init_point: data.init_point, preference_id: data.id, codigo });
});
