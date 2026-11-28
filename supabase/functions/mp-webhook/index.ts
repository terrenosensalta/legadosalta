// Recibe los avisos de Mercado Pago, consulta el pago real y, si está aprobado,
// marca el pedido como "Pagado" en la planilla (la misma que usa pedidos.html).
// Secretos: MP_ACCESS_TOKEN (obligatorio), MP_WEBHOOK_SECRET, PEDIDOS_URL, PEDIDOS_CLAVE (opcionales).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  const ok = (msg = "ok", status = 200) => new Response(msg, { status });
  const url = new URL(req.url);
  const body = await req.json().catch(() => ({} as Record<string, any>));

  const tipo = body.type ?? url.searchParams.get("type") ?? url.searchParams.get("topic") ?? "";
  const dataIdQuery = url.searchParams.get("data.id") ?? "";
  const pagoId = String(body?.data?.id ?? dataIdQuery ?? url.searchParams.get("id") ?? "");
  if (tipo !== "payment" || !/^\d+$/.test(pagoId)) return ok("ignorado");

  const secret = Deno.env.get("MP_WEBHOOK_SECRET");
  if (secret) {
    const firma = req.headers.get("x-signature") ?? "";
    const requestId = req.headers.get("x-request-id") ?? "";
    const partes = Object.fromEntries(firma.split(",").map((p) => p.trim().split("=", 2)));
    const manifiesto = `id:${(dataIdQuery || pagoId).toLowerCase()};request-id:${requestId};ts:${partes.ts ?? ""};`;
    if (!partes.v1 || (await hmacHex(secret, manifiesto)) !== partes.v1) {
      console.warn("Firma inválida para el pago", pagoId);
      return ok("firma invalida", 401);
    }
  }

  const token = Deno.env.get("MP_ACCESS_TOKEN");
  if (!token) return ok("sin token", 500);

  const res = await fetch(`https://api.mercadopago.com/v1/payments/${pagoId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    console.error("No se pudo consultar el pago", pagoId, res.status);
    return ok("reintentar", 500); // Mercado Pago vuelve a avisar
  }
  const pago = await res.json();
  const estado = pago.status as string;
  const pedido = pago.external_reference as string;
  console.log(`Pago ${pagoId} · pedido ${pedido} · ${estado} · $${pago.transaction_amount} en ${pago.installments} cuota(s)`);

  const pedidosUrl = Deno.env.get("PEDIDOS_URL");
  const clave = Deno.env.get("PEDIDOS_CLAVE");
  if (estado === "approved" && pedido && pedidosUrl && clave) {
    const monto = Number(pago.transaction_amount || 0).toLocaleString("es-AR");
    await fetch(pedidosUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({
        action: "actualizar",
        clave,
        codigo: pedido,
        estado: "Pagado",
        notaInterna: `Mercado Pago op. ${pagoId} · $${monto} en ${pago.installments} cuota(s) · ${pago.payment_method_id} · ${pago.payer?.email ?? ""}`,
      }),
      redirect: "follow",
    }).catch((e) => console.error("No se pudo actualizar la planilla", e));
  }

  return ok();
});
