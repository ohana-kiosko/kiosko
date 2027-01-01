// Panel del dueño en el móvil y copia en internet del kiosko (dueño, 21 nov 2026: «quiero ver en el móvil las horas de los
// camareros, con su horario ordinario y que cuente solas las horas extra, y las cajas»). Todo separado de la escuela.
//
// Datos: almacén privado de Vercel Blob «kiosko-blob» (Frankfurt). Dos ficheros:
//   kiosko/estado.json  lo sube la tablet: cajas cerradas, caja abierta, fichajes y camareros que conoce
//   kiosko/config.json  lo guarda el dueño desde el panel: camareros, horas ordinarias por semana, € por hora extra y
//                       correcciones de fichajes (salidas olvidadas, fichajes a mano o borrados)
// Variables en Vercel (nunca en el código: el repositorio es público):
//   BLOB_READ_WRITE_TOKEN  la puso Vercel al conectar el almacén con el proyecto
//   TPV_CLAVE              la clave larga que inventó el dueño (la misma de la tablet). Con ella se entra en el panel y se
//                          conecta la tablet una vez. Si se cambia en Vercel, hay que volver a entrar en los dos sitios.
//
//   POST {a:'entrar', clave, quien:'tpv'|'dueno'}  -> {tok}
//   POST {a:'subir', datos}            (cabecera x-tok de la tablet)  -> guarda estado.json
//   GET  ?a=config                     (tablet o dueño)               -> config.json
//   GET  ?a=todo                       (dueño)                        -> {estado, config, vivo, registros, avisos, dias}
//   POST {a:'dia', f, datos|null}      (dueño)                        -> «Cómo fue el día» y marcas del día (kiosko/dias.json)
//   POST {a:'config', config}          (dueño)                        -> guarda config.json (sin tocar pedAjuste ni provProd)
//   POST {a:'pedido', aj, pp}          (dueño o tablet)               -> cambia los ajustes del pedido
//   POST {a:'enlace', acc, accId, amt} (tablet)                       -> enlace de pago de Stripe por el saldo de una cuenta
//   POST {a:'configCambios', base, set, del, obj, ids} (dueño) -> guarda solo lo cambiado, mezclado con lo último guardado
//   GET  ?a=configLog (dueño) -> registro de guardados y las 10 últimas copias de la configuración
//   POST {a:'enlaceCuenta', accId}     (dueño o camarero)            -> enlace de pago de una cuenta pendiente; el importe sale de vivo.cuentas
//   POST {a:'enlaces'} / {a:'enlaceAnula', accId|id} / {a:'enlaceAplicado', id}  (tablet) -> estado, anular, ya apuntado en caja
//   GET  ?a=salud                      (sin clave)                    -> comprueba que el almacén lee y escribe
//   POST {a:'diag', datos}             (tablet)                       -> diagnóstico de impresora y cajón (kiosko/diag.json)
//   GET  ?a=diag                       (sin clave)                    -> lo lee Claude: solo datos del aparato (USB, puertos, apps), sin ventas
//   POST {a:'vivo', datos}             (tablet)                       -> lo que pasa ahora en caja (cobros de hoy, mesas, faltas…)
//   GET  ?a=vivo                       (dueño)                        -> {vivo, modo}
//
// Espacio de cada camarero en su móvil (dueño, 30 nov 2026, fase 4). Mismo panel (/panel/), entrando como camarero:
//   POST {a:'entrarCam', nombre, clave}  -> {tok}   La clave del móvil la pone el dueño en el panel (Camareros › persona). Se
//                                         guarda solo su huella (camareros[i].cm, HMAC con TPV_CLAVE), nunca la clave.
//   GET  ?a=yo                         (camarero)  -> solo SUS datos: su ficha, sus fichajes con las correcciones, su horario
//                                                     previsto y sus registros. Nada de cajas, ventas ni de los demás.
//   POST {a:'registro', tipo:'trabajo'|'extra', f, d, h, nota}  (camarero) -> apunta horas trabajadas o extra (kiosko/registros.json)
//   POST {a:'borraRegistro', rid}      (camarero: los suyos sin revisar; dueño: cualquiera)
//   POST {a:'revisaRegistro', rid, st:'ok'|'no'}  (dueño)
//   El horario previsto lo pone el dueño en config.horario = [{id, p, f:'AAAA-MM-DD', d:'HH:MM', h:'HH:MM', nota}].
//   Tablón (dueño, 30 nov 2026: «que yo pueda añadir ahí los horarios y una imagen… y ellos lo vean»):
//   POST {a:'img', datos:'data:image/jpeg;base64,…'}  (dueño)  -> {img}  guarda la foto en kiosko/img/<img>.jpg (privada)
//   POST {a:'aviso', aviso:{tit, txt, img, para:['todos']|[ids]}}  (dueño) -> lo publica en kiosko/tablon.json
//   POST {a:'borraAviso', id}         (dueño)  -> lo quita (y su foto)
//   GET  ?a=img&id=<img>              (dueño, o camarero si el aviso es para él) -> la foto
//   POST {a:'registro', p, …}         (dueño)  -> apunta horas a un camarero; quedan ya revisadas («puesta por Dirección»)
//
// «En directo» (dueño, 23 nov 2026: «que pueda ir viendo lo que va pasando en caja»). Si el proyecto tiene una base Redis
// conectada (variables KV_REST_API_URL y KV_REST_API_TOKEN, o UPSTASH_REDIS_REST_URL y UPSTASH_REDIS_REST_TOKEN, las pone
// Vercel al conectarla), lo de ahora va ahí y la tablet lo manda cada 30 s (modo 'redis'). Si no, va al almacén Blob y la
// tablet lo manda cada 10-15 min para no pasar de las escrituras gratis (modo 'blob'). Se cambia solo, sin tocar código.
// El plan gratis da 2.000 escrituras al mes: la tablet sube solo al cerrar o abrir caja, al fichar y, como mucho, una vez
// por hora si hubo ventas.
const crypto = require('crypto');

const API_BLOB = 'https://vercel.com/api/blob/';
const tokBlob = () => process.env.BLOB_READ_WRITE_TOKEN || '';
const tienda = t => (t.split('_')[3] || '');

// ---- Enlaces de cobro con Stripe (dueño, 8 dic 2026): cuentas que se quedaron a deber; el enlace va al WhatsApp de la escuela,
// que se lo reenvía al cliente. Usa la misma clave STRIPE_SECRET_KEY que el cobro con la tablet (api/tpv.js).
// kiosko/enlaces.json = {lista:[{id, acc, accId, amt, plink, price, url, st:'activo'|'anulado'|'pagado', t, pagado, pi, aplicado}]}
async function stripeApi(metodo, ruta, cuerpo) {
  const K = process.env.STRIPE_SECRET_KEY;
  if (!K) throw new Error('Falta STRIPE_SECRET_KEY en Vercel');
  const r = await fetch('https://api.stripe.com/v1/' + ruta, { method: metodo, headers: { Authorization: 'Bearer ' + K, 'Content-Type': 'application/x-www-form-urlencoded' }, body: cuerpo ? new URLSearchParams(cuerpo).toString() : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error('Stripe: ' + ((j.error && j.error.message) || r.status));
  return j;
}
const leeEnlaces = async () => { const x = await leer('kiosko/enlaces.json'); return x && Array.isArray(x.lista) ? x : { lista: [] }; };
async function anulaEnlace(e) {
  if (e.st !== 'activo') return;
  try { await stripeApi('POST', 'payment_links/' + encodeURIComponent(e.plink), { active: 'false' }); } catch (err) { console.error('anular', e.id, err.message); }
  e.st = 'anulado'; e.anulado = Date.now();
}
// Mira en Stripe si alguien pagó (también los anulados de los últimos 3 días: alguien pudo empezar a pagar justo antes).
async function revisaEnlaces(E) {
  const ahora = Date.now();
  for (const e of E.lista) {
    if (e.st === 'pagado') continue;
    if (e.st === 'anulado' && ahora - (e.anulado || 0) > 3 * 864e5) continue;
    try {
      const r = await stripeApi('GET', 'checkout/sessions?limit=3&status=complete&payment_link=' + encodeURIComponent(e.plink));
      const s = (r.data || []).find(x => x.payment_status === 'paid');
      if (s) { e.tarde = e.st === 'anulado' ? 1 : undefined; e.st = 'pagado'; e.pagado = (s.created || 0) * 1000 || ahora; e.pi = s.payment_intent || s.id; e.cobrado = (s.amount_total || 0) / 100; if (e.tarde) delete e.anulado; else delete e.tarde; }
    } catch (err) { console.error('revisar', e.id, err.message); }
  }
}

// Crea un enlace de pago de Stripe para una cuenta (anula antes los que hubiera de esa cuenta). No guarda: lo hace quien llama.
async function creaEnlace(E, acc, accId, amt, por) {
  for (const e of E.lista) if (e.accId === accId) await anulaEnlace(e);
  const id = 'e' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
  const nom = 'Cuenta ' + (acc || '') + ' · Kiosko Ohana Tres Piedras';
  const pr = await stripeApi('POST', 'prices', { currency: 'eur', unit_amount: String(amt), 'product_data[name]': nom.slice(0, 120) });
  const pl = await stripeApi('POST', 'payment_links', {
    'line_items[0][price]': pr.id, 'line_items[0][quantity]': '1',
    'restrictions[completed_sessions][limit]': '1',
    'metadata[eid]': id, 'metadata[acc]': acc, 'metadata[accId]': accId,
    'payment_intent_data[description]': nom.slice(0, 200), 'payment_intent_data[metadata][eid]': id,
    'after_completion[type]': 'hosted_confirmation',
    'after_completion[hosted_confirmation][custom_message]': '¡Gracias! Pago recibido en el kiosko Ohana Tres Piedras.',
  });
  E.lista.push({ id, acc, accId, amt: amt / 100, plink: pl.id, price: pr.id, url: pl.url, st: 'activo', t: Date.now(), test: !pl.livemode, por: String(por || '').slice(0, 60) });
  E.lista = E.lista.filter(e => e.st === 'activo' || !e.aplicado || Date.now() - (e.pagado || e.anulado || e.t) < 60 * 864e5).slice(-500);
  return { id, url: pl.url, amt: amt / 100, test: !pl.livemode };
}
// 27 dic 2026: el almacén de Vercel (Blob, plan gratis) llegó a su límite de operaciones y dejó de leer y guardar
// («No se pudo leer el almacén (403)»): no se podían modificar pedidos ni llegaban las cajas al móvil. Desde hoy todo se guarda
// en la base Redis (Upstash, gratis y con mucho más margen), que ya se usaba para el directo. La primera vez que se lee algo que
// no está en Redis se copia del almacén viejo si se puede; lo que no se pueda leer aún se recupera luego con a:'migra' (dueño).
const KB = r => 'kb:' + r;
async function leer(ruta) {
  if (!hayRedis()) return leerBlob(ruta);
  const v = await redis(['GET', KB(ruta)]);
  if (v != null) return JSON.parse(v);
  try { const o = await leerBlob(ruta); if (o != null) await redis(['SET', KB(ruta), JSON.stringify(o)]); return o; }
  catch (e) {
    console.error('Almacén viejo', ruta, e.message);
    // Sin la configuración no se puede trabajar (camareros, claves): mejor error que empezar con una vacía y pisarla.
    if (ruta === 'kiosko/config.json') throw e;
    return null;
  }
}
async function escribir(ruta, obj) {
  if (!hayRedis()) return escribirBlob(ruta, obj);
  await redis(['SET', KB(ruta), JSON.stringify(obj)]);
  return true;
}
async function leerBlob(ruta) {
  const t = tokBlob();
  const r = await fetch('https://' + tienda(t) + '.private.blob.vercel-storage.com/' + ruta + '?cache=0', { headers: { authorization: 'Bearer ' + t } });
  if (r.status === 404) return null;
  if (!r.ok) { console.error('Blob leer', ruta, r.status); throw new Error('No se pudo leer el almacén (' + r.status + ')'); }
  return r.json();
}

async function escribirBlob(ruta, obj) {
  const t = tokBlob();
  const r = await fetch(API_BLOB + '?pathname=' + encodeURIComponent(ruta), {
    method: 'PUT',
    headers: {
      authorization: 'Bearer ' + t, 'x-api-version': '13', 'x-vercel-blob-store-id': tienda(t), 'x-vercel-blob-access': 'private',
      'x-add-random-suffix': '0', 'x-allow-overwrite': '1', 'x-content-type': 'application/json', 'x-cache-control-max-age': '60',
    },
    body: JSON.stringify(obj),
  });
  if (!r.ok) { console.error('Blob escribir', ruta, r.status, (await r.text()).slice(0, 300)); throw new Error('No se pudo guardar en el almacén (' + r.status + ')'); }
  return true;
}

// Ficheros binarios (fotos del tablón) en el mismo almacén privado.
async function escribirBin(ruta, buf, tipo) {
  const t = tokBlob();
  const r = await fetch(API_BLOB + '?pathname=' + encodeURIComponent(ruta), {
    method: 'PUT',
    headers: { authorization: 'Bearer ' + t, 'x-api-version': '13', 'x-vercel-blob-store-id': tienda(t), 'x-vercel-blob-access': 'private',
      'x-add-random-suffix': '0', 'x-allow-overwrite': '1', 'x-content-type': tipo, 'x-cache-control-max-age': '3600' },
    body: buf,
  });
  if (!r.ok) { console.error('Blob escribir', ruta, r.status); throw new Error('No se pudo guardar la foto (' + r.status + ')'); }
}
async function leerBin(ruta) {
  const t = tokBlob();
  const r = await fetch('https://' + tienda(t) + '.private.blob.vercel-storage.com/' + ruta, { headers: { authorization: 'Bearer ' + t } });
  if (!r.ok) return null;
  return Buffer.from(await r.arrayBuffer());
}
async function borrarBlob(ruta) { // si falla no pasa nada: solo queda la foto sin usar
  try {
    const t = tokBlob();
    await fetch(API_BLOB + 'delete', { method: 'POST', headers: { authorization: 'Bearer ' + t, 'x-api-version': '13', 'x-vercel-blob-store-id': tienda(t), 'content-type': 'application/json' },
      body: JSON.stringify({ urls: ['https://' + tienda(t) + '.private.blob.vercel-storage.com/' + ruta] }) });
  } catch (e) { console.error('Blob borrar', ruta, e.message); }
}
async function leeTablon() { const r = await leer('kiosko/tablon.json'); return r && Array.isArray(r.lista) ? r : { lista: [] }; }
const paraMi = (a, id) => a && (!Array.isArray(a.para) || !a.para.length || a.para.includes('todos') || a.para.includes(id));

const RURL = () => (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').replace(/\/$/, '');
const RTOK = () => process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '';
const hayRedis = () => !!(RURL() && RTOK());
async function redis(cmd) {
  const r = await fetch(RURL(), { method: 'POST', headers: { authorization: 'Bearer ' + RTOK(), 'content-type': 'application/json' }, body: JSON.stringify(cmd) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { console.error('Redis', r.status, j.error); throw new Error('No se pudo usar la base en directo'); }
  return j.result;
}
const leeVivo = async () => hayRedis() ? JSON.parse((await redis(['GET', 'kiosko:vivo'])) || 'null') : leer('kiosko/vivo.json');
const guardaVivo = async d => hayRedis() ? redis(['SET', 'kiosko:vivo', JSON.stringify(d)]) : escribir('kiosko/vivo.json', d);

const firma = (C, txt) => crypto.createHmac('sha256', 'panel-kiosko|' + C).update(txt).digest('base64url');
// Devuelve 'tpv', 'dueno' o 'cam:<id>' (camarero). El token del camarero es cam_<id en base64url>.<azar>.<firma>.
function quienEs(req, C) {
  const tok = String(req.headers['x-tok'] || '');
  const [q, al, f] = tok.split('.');
  if (!q || !al || !f || !(['tpv', 'dueno'].includes(q) || /^cam_[A-Za-z0-9_-]+$/.test(q))) return null;
  const b = firma(C, q + '.' + al), a1 = Buffer.from(f), a2 = Buffer.from(b);
  if (!(a1.length === a2.length && crypto.timingSafeEqual(a1, a2))) return null;
  return q.startsWith('cam_') ? 'cam:' + Buffer.from(q.slice(4), 'base64url').toString('utf8') : q;
}
const huellaCam = (C, id, clave) => firma(C, 'cam|' + id + '|' + String(clave).trim());
const sinAcentos = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const RE_F = /^\d{4}-\d{2}-\d{2}$/, RE_H = /^([01]\d|2[0-3]):[0-5]\d$/;
async function leeRegistros() { const r = await leer('kiosko/registros.json'); return r && Array.isArray(r.lista) ? r : { lista: [] }; }
// Lo que ve un camarero: solo lo suyo. Las correcciones del dueño (fix, valida, pagado) van por clave «id|…», así que se filtran por id.
function datosDe(id, estado, config, regs, tablon) {
  const c = config || {}, al = c.alias || {}, delCam = k => String(k).split('|')[0];
  const suyo = p => p === id || al[p] === id;
  const yo = (c.camareros || []).find(x => x && x.id === id) || null;
  const filtra = o => Object.fromEntries(Object.entries(o || {}).filter(([k]) => suyo(delCam(k))));
  return {
    // 20 dic 2026: horario de todos (solo nombres y turnos, nada de dinero ni fichajes de los demás) y su sueldo.
    yo: yo ? { id: yo.id, nm: yo.nm, ord: yo.ord || [], activo: yo.activo !== false, nom: yo.nom || null,
      todos: (c.camareros || []).filter(x => x && x.id && x.activo !== false).map(x => ({ id: x.id, nm: x.nm })) } : null,
    estado: { fichajes: ((estado && estado.fichajes) || []).filter(f => f && suyo(f.p)), recibido: estado && estado.recibido },
    config: {
      camareros: yo ? [{ id: yo.id, nm: yo.nm, ord: yo.ord || [], activo: yo.activo !== false, nom: yo.nom || null, precios: yo.precios || [] }] : [],
      extra: c.extra, ordSem: filtra(c.ordSem), pagosX: (c.pagosX || []).filter(x => x && x.p === id), compens: (c.compens || []).filter(x => x && x.p === id),
      fichLog: (c.fichLog || []).filter(x => x && x.p === id).slice(-200),
      horFijo: c.horFijo || {}, horDia: c.horDia || {}, vac: c.vac || [],
      fix: filtra(c.fix), valida: filtra(c.valida), pagado: filtra(c.pagado),
      alias: Object.fromEntries(Object.entries(al).filter(([, v]) => v === id)),
      nuevos: (c.nuevos || []).filter(n => n && n.p === id),
      horario: c.horario || [],
      // Pedidos (14 dic 2026): lo mismo que ve Dirección en Pedidos, para que el camarero pueda pedir.
      provTel: c.provTel || {}, enviados: c.enviados || {}, pedAjuste: c.pedAjuste || {}, provProd: c.provProd || {}, pedPedido: c.pedPedido || {}, pedLlego: c.pedLlego || [], pedNuevas: c.pedNuevas || [],
    },
    registros: regs.lista.filter(r => r.p === id),
    avisos: ((tablon && tablon.lista) || []).filter(a => paraMi(a, id)).map(a => ({ id: a.id, t: a.t, tit: a.tit, txt: a.txt, img: a.img })),
  };
}

async function cuerpo(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch (e) { return {}; } }
  const trozos = []; for await (const c of req) trozos.push(c);
  try { return JSON.parse(Buffer.concat(trozos).toString('utf8') || '{}'); } catch (e) { return {}; }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const C = String(process.env.TPV_CLAVE || '').trim();
  const faltan = [!C && 'TPV_CLAVE', !tokBlob() && 'BLOB_READ_WRITE_TOKEN'].filter(Boolean);
  if (faltan.length) return res.status(503).json({ error: 'Faltan variables en Vercel: ' + faltan.join(', ') });
  const a = (req.query && req.query.a) || '';
  try {
    if (req.method === 'GET' && a === 'salud') {
      const s = await leer('kiosko/salud.json');
      let escrito = false;
      if (!s) { await escribir('kiosko/salud.json', { t: Date.now() }); escrito = true; } // solo la primera vez: no gasta escrituras
      const otra = await leer('kiosko/salud.json');
      return res.status(200).json({ ok: !!(otra && otra.t), escrito });
    }
    if (req.method === 'GET' && a === 'diag') return res.status(200).json({ diag: (await leer('kiosko/diag.json')) || null });
    if (req.method === 'GET') {
      const q = quienEs(req, C);
      if (!q) return res.status(401).json({ error: 'Hay que volver a entrar.' });
      if (a === 'img') {
        const img = String(req.query.id || '');
        if (!/^[A-Za-z0-9_-]{6,40}$/.test(img)) return res.status(400).json({ error: 'Foto no válida' });
        if (q.startsWith('cam:')) {
          const tab = await leeTablon();
          if (!tab.lista.some(x => x.img === img && paraMi(x, q.slice(4)))) return res.status(403).json({ error: 'No permitido' });
        } else if (q !== 'dueno') return res.status(403).json({ error: 'No permitido' });
        const buf = await leerBin('kiosko/img/' + img + '.jpg');
        if (!buf) return res.status(404).json({ error: 'La foto ya no está' });
        res.setHeader('Content-Type', 'image/jpeg'); res.setHeader('Cache-Control', 'private, max-age=3600');
        return res.status(200).end(buf);
      }
      if (q.startsWith('cam:')) {
        if (a !== 'yo') return res.status(403).json({ error: 'No permitido' });
        const id = q.slice(4);
        const [estado, config, regs, tab] = await Promise.all([leer('kiosko/estado.json'), leer('kiosko/config.json'), leeRegistros(), leeTablon().catch(() => ({ lista: [] }))]);
        const cam = ((config && config.camareros) || []).find(x => x && x.id === id);
        if (!cam || cam.activo === false || !cam.cm) return res.status(401).json({ error: 'Hay que volver a entrar.' });
        const vivo = await leeVivo().catch(() => null);
        // pedVivo: solo la lista de pedidos de la tablet (no lleva caja ni ventas).
        const pedVivo = vivo ? { pedidos: vivo.pedidos || {}, provs: vivo.provs || [], t: vivo.t, recibido: vivo.recibido } : null;
        return res.status(200).json(Object.assign(datosDe(id, estado, config, regs, tab), { cuentas: ((vivo && vivo.cuentas) || []).filter(x => x && x.id), vivoT: (vivo && (vivo.recibido || vivo.t)) || null, pedVivo }));
      }
      if (a === 'config') return res.status(200).json({ config: (await leer('kiosko/config.json')) || {} });
      if (a === 'configLog' && q === 'dueno') { const [lg, cp] = await Promise.all([leer('kiosko/config-log.json'), leer('kiosko/config-copias.json')]); return res.status(200).json({ log: (lg && lg.lista) || [], copias: ((cp && cp.lista) || []).map(x => ({ t: x.t, config: x.config })) }); }
      // 1 ene 2027 (dueño): exportar para la gestoría. Devuelve el detalle de cada caja (cobros y tickets) entre dos fechas
      // y los tickets guardados en la tablet antes de que existiera este detalle.
      if (a === 'gestoria' && q === 'dueno') {
        if (!hayRedis()) return res.status(400).json({ error: 'No hay base Redis' });
        const de = String(req.query.desde || ''), ha = String(req.query.hasta || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(de) || !/^\d{4}-\d{2}-\d{2}$/.test(ha)) return res.status(400).json({ error: 'Fechas no válidas' });
        const t0 = new Date(de + 'T00:00:00Z').getTime() - 2 * 864e5, t1 = new Date(ha + 'T23:59:59Z').getTime() + 2 * 864e5;
        const ids = (await redis(['ZRANGEBYSCORE', 'kb:kiosko/vidx', String(t0), String(t1)])) || [];
        const cajas = ids.length ? ((await redis(['MGET', ...ids.map(i => 'kb:kiosko/v/' + i)])) || []).map(x => { try { return JSON.parse(x) } catch (e) { return null } }).filter(Boolean) : [];
        const meses = []; for (let d = new Date(de.slice(0, 7) + '-01T00:00:00Z'); d <= new Date(ha + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1)) meses.push(d.toISOString().slice(0, 7));
        const th = meses.length ? ((await redis(['MGET', ...meses.map(m => 'kb:kiosko/tkh/' + m)])) || []).flatMap(x => { try { return JSON.parse(x) || [] } catch (e) { return [] } }) : [];
        return res.status(200).json({ cajas, tickets: th });
      }
      if (a === 'todo' && q === 'dueno') {
        const [estado, config, vivo, regs, tab, dias] = await Promise.all([leer('kiosko/estado.json'), leer('kiosko/config.json'), leeVivo().catch(() => null), leeRegistros().catch(() => ({ lista: [] })), leeTablon().catch(() => ({ lista: [] })), leer('kiosko/dias.json').catch(() => null)]);
        return res.status(200).json({ estado: estado || null, config: config || {}, vivo: vivo || null, registros: regs.lista, avisos: tab.lista, dias: dias || {}, modo: hayRedis() ? 'redis' : 'blob' });
      }
      if (a === 'vivo' && q === 'dueno') return res.status(200).json({ vivo: (await leeVivo()) || null, modo: hayRedis() ? 'redis' : 'blob' });
      return res.status(400).json({ error: 'Acción no válida' });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Método no válido' });
    const b = await cuerpo(req);
    if (b.a === 'entrar') {
      const quien = b.quien === 'tpv' ? 'tpv' : 'dueno';
      const dada = Buffer.from(String(b.clave || '').trim()), buena = Buffer.from(C);
      if (dada.length !== buena.length || !crypto.timingSafeEqual(dada, buena)) {
        await new Promise(r => setTimeout(r, 800));
        return res.status(401).json({ error: 'Clave incorrecta. Es la clave larga del TPV que pusiste en Vercel (TPV_CLAVE).' });
      }
      const al = crypto.randomBytes(12).toString('base64url');
      return res.status(200).json({ tok: quien + '.' + al + '.' + firma(C, quien + '.' + al) });
    }
    if (b.a === 'entrarCam') {
      const config = (await leer('kiosko/config.json')) || {};
      const nm = sinAcentos(b.nombre), clave = String(b.clave || '').trim();
      const cand = (config.camareros || []).filter(x => x && x.activo !== false && x.cm && nm &&
        (sinAcentos(x.nm) === nm || sinAcentos(x.nm).split(/\s+/)[0] === nm));
      const cam = cand.find(x => { const h1 = Buffer.from(huellaCam(C, x.id, clave)), h2 = Buffer.from(String(x.cm)); return h1.length === h2.length && crypto.timingSafeEqual(h1, h2); });
      if (!cam || !/^\d{4,8}$/.test(clave)) {
        await new Promise(r => setTimeout(r, 900));
        return res.status(401).json({ error: 'Nombre o clave incorrectos. La clave del móvil te la da Dirección.' });
      }
      const qq = 'cam_' + Buffer.from(cam.id, 'utf8').toString('base64url'), al = crypto.randomBytes(12).toString('base64url');
      return res.status(200).json({ tok: qq + '.' + al + '.' + firma(C, qq + '.' + al), nm: cam.nm });
    }
    const q = quienEs(req, C);
    if (!q) return res.status(401).json({ error: 'Hay que volver a entrar.' });
    if (b.a === 'registro' && (q.startsWith('cam:') || q === 'dueno')) {
      const dir = q === 'dueno', id = dir ? String(b.p || '') : q.slice(4), tipo = b.tipo === 'extra' ? 'extra' : 'trabajo';
      const f = String(b.f || ''), d = String(b.d || ''), h = String(b.h || ''), nota = String(b.nota || '').trim().slice(0, 300);
      if (!RE_F.test(f) || !RE_H.test(d) || !RE_H.test(h) || d === h) return res.status(400).json({ error: 'Pon el día y las horas de inicio y fin.' });
      const config = (await leer('kiosko/config.json')) || {};
      const cam = (config.camareros || []).find(x => x && x.id === id);
      if (dir ? !cam : (!cam || cam.activo === false || !cam.cm)) return res.status(dir ? 400 : 401).json({ error: dir ? 'Ese camarero no está en la lista.' : 'Hay que volver a entrar.' });
      const regs = await leeRegistros();
      const r = { id: crypto.randomBytes(6).toString('base64url'), p: id, nm: cam.nm, tipo, f, d, h, nota, t: Date.now(), st: dir ? 'ok' : 'pend' };
      if (dir) { r.dir = 1; r.rev = r.t; }
      regs.lista.push(r); if (regs.lista.length > 3000) regs.lista = regs.lista.slice(-3000);
      await escribir('kiosko/registros.json', regs);
      return res.status(200).json({ ok: true, registro: r });
    }
    if (b.a === 'borraRegistro' && (q === 'dueno' || q.startsWith('cam:'))) {
      const regs = await leeRegistros(), i = regs.lista.findIndex(r => r.id === b.rid);
      if (i < 0) return res.status(404).json({ error: 'Ya no existe' });
      const r = regs.lista[i];
      if (q !== 'dueno' && (r.p !== q.slice(4) || r.st !== 'pend')) return res.status(403).json({ error: 'Solo puedes quitar tus registros sin revisar.' });
      regs.lista.splice(i, 1); await escribir('kiosko/registros.json', regs);
      return res.status(200).json({ ok: true });
    }
    if (b.a === 'revisaRegistro' && q === 'dueno') {
      const regs = await leeRegistros(), r = regs.lista.find(x => x.id === b.rid);
      if (!r) return res.status(404).json({ error: 'Ya no existe' });
      r.st = b.st === 'no' ? 'no' : b.st === 'pend' ? 'pend' : 'ok'; r.rev = Date.now();
      await escribir('kiosko/registros.json', regs);
      return res.status(200).json({ ok: true, registro: r });
    }
    // Cuentas por cobrar desde el móvil (dueño, 9 dic 2026: «tanto yo como cualquier camarero pueda mandarle rápidamente un mensaje
    // con un enlace de pago para pagar la cuenta que hay pendiente… también desde casa»). El importe NO lo manda el móvil: sale de lo
    // último que subió la tablet (vivo.cuentas, por el id de la cuenta). Si ya hay un enlace activo por ese mismo importe, se reutiliza.
    if (b.a === 'enlaceCuenta' && (q === 'dueno' || q.startsWith('cam:'))) {
      let por = 'Dirección';
      if (q.startsWith('cam:')) {
        const config = (await leer('kiosko/config.json')) || {};
        const cam = (config.camareros || []).find(x => x && x.id === q.slice(4));
        if (!cam || cam.activo === false || !cam.cm) return res.status(401).json({ error: 'Hay que volver a entrar.' });
        por = cam.nm || 'Camarero';
      }
      const accId = String(b.accId || '').slice(0, 80), vivo = await leeVivo().catch(() => null);
      const c = ((vivo && vivo.cuentas) || []).find(x => x && x.id && x.id === accId);
      if (!c) return res.status(404).json({ error: 'Esa cuenta ya no está pendiente en la tablet.' });
      const amt = Math.round(+c.p * 100);
      if (!(amt >= 50)) return res.status(400).json({ error: 'Stripe no deja cobrar menos de 0,50 €.' });
      const E = await leeEnlaces();
      await revisaEnlaces(E);
      if (E.lista.some(e => e.accId === accId && e.st === 'pagado' && !e.aplicado)) { await escribir('kiosko/enlaces.json', E); return res.status(409).json({ error: 'Esa cuenta ya se ha pagado con el enlace; la tablet la apunta en un momento.' }); }
      const ya = E.lista.find(e => e.accId === accId && e.st === 'activo' && Math.round(e.amt * 100) === amt);
      const r = ya ? { id: ya.id, url: ya.url, amt: ya.amt, test: !!ya.test } : await creaEnlace(E, String(c.n || '').slice(0, 60), accId, amt, por);
      await escribir('kiosko/enlaces.json', E);
      return res.status(200).json(Object.assign(r, { acc: c.n, vivoT: vivo && (vivo.recibido || vivo.t) }));
    }
    if (q.startsWith('cam:') && b.a !== 'pedido') return res.status(403).json({ error: 'No permitido' });
    // Registro diario (8 dic 2026): lo que apunta el dueño de cada día («Cómo fue el día», evento, festivo…). Una entrada por fecha,
    // así que corregir un día lo sobrescribe y nunca se duplica. Lo demás de la ficha (ventas, personal, gastos) se calcula en el panel.
    if (b.a === 'dia' && q === 'dueno') {
      const f = String(b.f || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) return res.status(400).json({ error: 'Fecha no válida' });
      const x = b.datos && typeof b.datos === 'object' ? b.datos : null;
      const D = (await leer('kiosko/dias.json')) || {};
      if (!x) delete D[f];
      else {
        const o = { t: Date.now() };
        ['nota', 'franja', 'evento', 'abre', 'cierra'].forEach(k => { if (x[k] != null && String(x[k]).trim()) o[k] = String(x[k]).slice(0, k === 'nota' ? 600 : 120); });
        if (['fuerte', 'normal', 'flojo'].includes(x.val)) o.val = x.val;
        if (['sol', 'nubes', 'lluvia', 'viento'].includes(x.tiempo)) o.tiempo = x.tiempo;
        if (+x.cam >= 0 && +x.cam <= 30 && x.cam !== '' && x.cam != null) o.cam = Math.round(+x.cam);
        if (+x.horas > 0 && +x.horas <= 16) o.horas = Math.round(+x.horas);
        if (['falta', 'bien', 'sobra'].includes(x.gente)) o.gente = x.gente;
        if (['antes', 'tarde', 'normal'].includes(x.cierre)) o.cierre = x.cierre;
        if (x.festivo) o.festivo = 1;
        if (x.puente) o.puente = 1;
        if (x.cerrado) o.cerrado = 1; // 24 dic 2026: día que no se abre
        D[f] = o;
      }
      await escribir('kiosko/dias.json', D);
      return res.status(200).json({ ok: true, dias: D });
    }
    if (b.a === 'img' && q === 'dueno') {
      const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.datos || ''));
      if (!m) return res.status(400).json({ error: 'La foto tiene que ser JPG.' });
      const buf = Buffer.from(m[1], 'base64');
      if (buf.length > 2.5e6) return res.status(413).json({ error: 'La foto es demasiado grande.' });
      if (!(buf[0] === 0xFF && buf[1] === 0xD8)) return res.status(400).json({ error: 'La foto tiene que ser JPG.' });
      const img = crypto.randomBytes(12).toString('base64url');
      await escribirBin('kiosko/img/' + img + '.jpg', buf, 'image/jpeg');
      return res.status(200).json({ ok: true, img });
    }
    if (b.a === 'aviso' && q === 'dueno') {
      const v = b.aviso || {}, tit = String(v.tit || '').trim().slice(0, 120), txt = String(v.txt || '').trim().slice(0, 4000);
      const img = /^[A-Za-z0-9_-]{6,40}$/.test(String(v.img || '')) ? String(v.img) : '';
      const para = Array.isArray(v.para) && v.para.length ? v.para.map(String).slice(0, 50) : ['todos'];
      if (!tit && !txt && !img) return res.status(400).json({ error: 'Escribe algo o pon una foto.' });
      const tab = await leeTablon();
      const a = { id: crypto.randomBytes(6).toString('base64url'), t: Date.now(), tit, txt, img, para };
      tab.lista.unshift(a); if (tab.lista.length > 300) tab.lista = tab.lista.slice(0, 300);
      await escribir('kiosko/tablon.json', tab);
      return res.status(200).json({ ok: true, aviso: a });
    }
    if (b.a === 'borraAviso' && q === 'dueno') {
      const tab = await leeTablon(), a = tab.lista.find(x => x.id === b.id);
      if (!a) return res.status(404).json({ error: 'Ya no existe' });
      tab.lista = tab.lista.filter(x => x.id !== b.id);
      await escribir('kiosko/tablon.json', tab);
      if (a.img && !tab.lista.some(x => x.img === a.img)) await borrarBlob('kiosko/img/' + a.img + '.jpg');
      return res.status(200).json({ ok: true });
    }
    if (b.a === 'subir' && q === 'tpv') {
      const d = b.datos;
      if (!d || typeof d !== 'object' || !Array.isArray(d.cierres) || !Array.isArray(d.fichajes)) return res.status(400).json({ error: 'Datos no válidos' });
      d.recibido = Date.now();
      // Archivo por años (8 dic 2026, registro diario): la tablet manda los fichajes de los últimos 130 días y sus últimas cajas.
      // Lo anterior que ya estaba guardado se conserva, para no perder el histórico si la tablet se queda sin datos.
      // Las cajas que el dueño eliminó en la tablet (d.borrados, por su hora de cierre) no se recuperan.
      try {
        const antes = await leer('kiosko/estado.json');
        if (antes) {
          const bor = new Set((Array.isArray(d.borrados) ? d.borrados : []).map(Number));
          const minC = d.cierres.length ? Math.min(...d.cierres.map(x => +x.hasta || Infinity)) : Infinity;
          const ya = new Set(d.cierres.map(x => +x.hasta));
          const viejasC = (antes.cierres || []).filter(x => x && +x.hasta < minC && !ya.has(+x.hasta) && !bor.has(+x.hasta));
          if (viejasC.length) d.cierres = d.cierres.concat(viejasC).slice(0, 5000);
          const fD = +d.fDesde || (d.fichajes.length ? Math.min(...d.fichajes.map(f => +f.in || Infinity)) : Infinity);
          const yaF = new Set(d.fichajes.map(f => f.p + '|' + f.in));
          const viejosF = (antes.fichajes || []).filter(f => f && +f.in < fD && !yaF.has(f.p + '|' + f.in));
          if (viejosF.length) d.fichajes = viejosF.concat(d.fichajes).slice(-20000);
        }
      } catch (e) { console.error('Archivo', e.message); }
      await escribir('kiosko/estado.json', d);
      return res.status(200).json({ ok: true, t: d.recibido });
    }
    // Crea el enlace de cobro del saldo pendiente de una cuenta. Anula los anteriores de la misma cuenta.
    // 1 ene 2027: al cerrar cada caja la tablet manda sus cobros y tickets (para exportar a la gestoría). Se guarda tal cual, una vez por caja.
    if (b.a === 'ventasCaja' && q === 'tpv') {
      if (!hayRedis()) return res.status(400).json({ error: 'No hay base Redis' });
      const x = b.caja || {}, cid = +x.cid;
      if (!(cid > 1.7e12) || !Array.isArray(x.cobros) || !Array.isArray(x.tickets)) return res.status(400).json({ error: 'Datos no válidos' });
      await redis(['SET', 'kb:kiosko/v/' + cid, JSON.stringify({ cid, desde: +x.desde || 0, cobros: x.cobros.slice(0, 5000), tickets: x.tickets.slice(0, 5000), recibido: Date.now() })]);
      await redis(['ZADD', 'kb:kiosko/vidx', String(cid), String(cid)]);
      return res.status(200).json({ ok: true });
    }
    // Tickets guardados en la tablet antes de lo anterior (desde el 8 dic 2026), por meses; se juntan sin repetir.
    if (b.a === 'ticketsHist' && q === 'tpv') {
      if (!hayRedis()) return res.status(400).json({ error: 'No hay base Redis' });
      const mes = String(b.mes || ''), L = Array.isArray(b.tickets) ? b.tickets.slice(0, 20000) : null;
      if (!/^\d{4}-\d{2}$/.test(mes) || !L) return res.status(400).json({ error: 'Datos no válidos' });
      const ya = JSON.parse((await redis(['GET', 'kb:kiosko/tkh/' + mes])) || '[]'), M = new Map();
      ya.concat(L).forEach(t => { if (t && t.n != null && t.t) M.set(t.n + '|' + t.t, t) });
      await redis(['SET', 'kb:kiosko/tkh/' + mes, JSON.stringify([...M.values()].sort((a, b) => a.t - b.t))]);
      return res.status(200).json({ ok: true, n: M.size });
    }
    if (b.a === 'enlace' && q === 'tpv') {
      const amt = Math.round(+b.amt * 100), accId = String(b.accId || '').slice(0, 80), acc = String(b.acc || '').slice(0, 60);
      if (!(amt >= 50) || !accId) return res.status(400).json({ error: 'Importe o cuenta no válidos (mínimo 0,50 €)' });
      const E = await leeEnlaces();
      const r = await creaEnlace(E, acc, accId, amt, 'Tablet');
      await escribir('kiosko/enlaces.json', E);
      return res.status(200).json(r);
    }
    // Anula el enlace de una cuenta (el saldo cambió o se cobró de otra forma).
    if (b.a === 'enlaceAnula' && q === 'tpv') {
      const E = await leeEnlaces();let n = 0;
      for (const e of E.lista) if ((b.id && e.id === b.id) || (b.accId && e.accId === b.accId)) { if (e.st === 'activo') n++; await anulaEnlace(e); }
      await escribir('kiosko/enlaces.json', E);
      return res.status(200).json({ ok: true, anulados: n });
    }
    // La tablet pregunta qué enlaces se han pagado y aún no ha apuntado en caja.
    if (b.a === 'enlaces' && (q === 'tpv' || q === 'dueno')) {
      const E = await leeEnlaces();
      await revisaEnlaces(E);
      await escribir('kiosko/enlaces.json', E);
      return res.status(200).json({ lista: E.lista.filter(e => e.st === 'activo' || (e.st === 'pagado' && !e.aplicado)).map(e => ({ id: e.id, acc: e.acc, accId: e.accId, amt: e.amt, st: e.st, url: e.url, pagado: e.pagado, cobrado: e.cobrado, pi: e.pi, tarde: e.tarde })) });
    }
    // La tablet ya apuntó el cobro en caja: no se vuelve a dar.
    if (b.a === 'enlaceAplicado' && q === 'tpv') {
      const E = await leeEnlaces();const e = E.lista.find(x => x.id === b.id);
      if (e) { e.aplicado = Date.now(); await escribir('kiosko/enlaces.json', E); }
      return res.status(200).json({ ok: !!e });
    }
    if (b.a === 'vivo' && q === 'tpv') {
      const d = b.datos;
      if (!d || typeof d !== 'object' || JSON.stringify(d).length > 200000) return res.status(400).json({ error: 'Datos no válidos' });
      d.recibido = Date.now();
      await guardaVivo(d);
      return res.status(200).json({ ok: true, modo: hayRedis() ? 'redis' : 'blob' });
    }
    if (b.a === 'diag' && q === 'tpv') {
      const d = b.datos;
      if (!d || typeof d !== 'object' || JSON.stringify(d).length > 300000) return res.status(400).json({ error: 'Datos no válidos' });
      d.recibido = Date.now();
      await escribir('kiosko/diag.json', d);
      return res.status(200).json({ ok: true });
    }
    // Ajustes del pedido (2 dic 2026): los cambian el dueño desde el móvil y el administrador desde la tablet, y los dos ven lo mismo.
    // aj = {«nm:producto»: {q, pv} | null (borrar)}, pp = {clave del almacén: proveedor | null}. Se mezclan con lo que ya hay.
    if (b.a === 'pedido' && (q === 'dueno' || q === 'tpv' || q.startsWith('cam:'))) {
      if (q.startsWith('cam:')) {
        const cf = (await leer('kiosko/config.json')) || {}, cam = (cf.camareros || []).find(x => x && x.id === q.slice(4));
        if (!cam || cam.activo === false || !cam.cm) return res.status(401).json({ error: 'Hay que volver a entrar.' });
      }
      const aj = b.aj && typeof b.aj === 'object' ? b.aj : {}, pp = b.pp && typeof b.pp === 'object' ? b.pp : {};
      if (JSON.stringify(b).length > 60000) return res.status(413).json({ error: 'Demasiados datos' });
      const c = (await leer('kiosko/config.json')) || {}, ahora = Date.now();
      c.pedAjuste = c.pedAjuste && typeof c.pedAjuste === 'object' ? c.pedAjuste : {};
      c.provProd = c.provProd && typeof c.provProd === 'object' ? c.provProd : {};
      Object.entries(aj).forEach(([k, v]) => {
        k = String(k).slice(0, 120); if (!k) return;
        if (!v || typeof v !== 'object') { delete c.pedAjuste[k]; return; }
        const x = { t: ahora, por: q };
        if ('q' in v) x.q = v.q === null ? null : String(v.q).slice(0, 80);
        if (v.pv) x.pv = String(v.pv).slice(0, 60);
        if ('q' in x || x.pv) c.pedAjuste[k] = x; else delete c.pedAjuste[k];
      });
      Object.entries(pp).forEach(([k, v]) => { k = String(k).slice(0, 80); if (!k) return; if (v) c.provProd[k] = String(v).slice(0, 60); else delete c.provProd[k]; });
      // 10 dic 2026 (dueño): «que aparezca un tic cuando el pedido esté hecho… los productos ya pedidos en verde claro… si al rato hay
      // que pedirle algo más, que sepamos qué está pedido y qué no… y cuando se le dé a "Ha llegado", eso desaparece».
      // pedPedido = {clave del producto (nm:…): cuándo se pidió}. pedLlego = avisos de «Ha llegado» dados en el móvil, que la tablet
      // recoge (suma al almacén y quita las faltas) y marca como hechos.
      c.pedPedido = c.pedPedido && typeof c.pedPedido === 'object' ? c.pedPedido : {};
      c.pedLlego = Array.isArray(c.pedLlego) ? c.pedLlego : [];
      const pm = b.pm && typeof b.pm === 'object' ? b.pm : {};
      Object.entries(pm).forEach(([k, v]) => { k = String(k).slice(0, 120); if (!k) return; if (v) c.pedPedido[k] = ahora; else delete c.pedPedido[k]; });
      if (b.llego && typeof b.llego === 'object' && Array.isArray(b.llego.nks)) {
        const nks = b.llego.nks.map(x => String(x).slice(0, 120)).filter(Boolean).slice(0, 200);
        nks.forEach(k => delete c.pedPedido[k]);
        c.pedLlego.push({ id: 'l' + ahora.toString(36) + crypto.randomBytes(2).toString('hex'), pv: String(b.llego.pv || '').slice(0, 60), nks, t: ahora, por: q });
      }
      // 24 dic 2026 (dueño): los pedidos son siempre a mano y con cantidad. Falta apuntada desde el móvil (Dirección o camarero):
      // se guarda aquí hasta que la tablet la recoge en su lista de faltas (nuevaHecha).
      c.pedNuevas = Array.isArray(c.pedNuevas) ? c.pedNuevas : [];
      if (b.nueva && typeof b.nueva === 'object') {
        const nm = String(b.nueva.nm || '').trim().slice(0, 80), cq = String(b.nueva.q || '').trim().slice(0, 80);
        if (!nm || !cq) return res.status(400).json({ error: 'Pon el producto y la cantidad.' });
        c.pedNuevas.push({ id: 'n' + ahora.toString(36) + crypto.randomBytes(2).toString('hex'), nm, q: cq, pv: String(b.nueva.pv || 'Por definir').slice(0, 60), t: ahora, por: q });
      }
      if (Array.isArray(b.nuevaHecha)) b.nuevaHecha.forEach(id => { const e = c.pedNuevas.find(x => x.id === id); if (e && !e.hecho) e.hecho = ahora; });
      c.pedNuevas = c.pedNuevas.filter(e => ahora - e.t < 3 * 864e5).slice(-80);
      if (b.llegoHecho) { const e = c.pedLlego.find(x => x.id === b.llegoHecho); if (e && !e.hecho) e.hecho = ahora; }
      // «Enviado» por WhatsApp desde un móvil (Dirección o camarero): se apunta aquí para no pisar el resto de la configuración.
      if (b.env) { c.enviados = c.enviados && typeof c.enviados === 'object' ? c.enviados : {}; c.enviados[String(b.env).slice(0, 60)] = { t: ahora, por: q }; }
      Object.keys(c.pedPedido).forEach(k => { if (ahora - c.pedPedido[k] > 30 * 864e5) delete c.pedPedido[k]; });
      c.pedLlego = c.pedLlego.filter(e => ahora - e.t < 3 * 864e5).slice(-60);
      c.t = ahora;
      await escribir('kiosko/config.json', c);
      return res.status(200).json({ ok: true, t: c.t, pedAjuste: c.pedAjuste, provProd: c.provProd, pedPedido: c.pedPedido, pedLlego: c.pedLlego, pedNuevas: c.pedNuevas, enviados: c.enviados || {} });
    }
    // Guardado por cambios (14 dic 2026). El dueño contó que «los cambios de horario y horas que hice el fin de semana no quedaron
    // guardados». Antes el móvil mandaba la configuración ENTERA: una copia vieja (otra pantalla, otro móvil o la app abierta desde
    // antes) pisaba lo guardado después. Ahora manda solo lo que ha cambiado y aquí se mezcla con lo último guardado:
    //   set  = {clave: valor entero}, del = [claves a borrar],
    //   obj  = {clave: {subclave: valor | null}}       (objetos: pagado, fix, valida, alias, liqExtra…)
    //   ids  = {clave: {id: elemento | null}}           (listas con id: camareros, horario, nuevos, pagos…)
    // Devuelve la configuración completa ya guardada. Cada guardado queda apuntado en kiosko/config-log.json y se guardan copias
    // de las 10 últimas versiones (kiosko/config-copias.json) para poder recuperar algo perdido.
    // Pone la configuración en Redis cuando aún no hay ninguna (27 dic 2026, cambio de almacén). Nunca pisa una que ya exista.
    if (b.a === 'semilla' && q === 'dueno') {
      if (!hayRedis()) return res.status(400).json({ error: 'No hay base Redis' });
      const c = b.config;
      if (!c || typeof c !== 'object' || !Array.isArray(c.camareros) || !c.camareros.length) return res.status(400).json({ error: 'Datos no válidos' });
      if (await redis(['GET', KB('kiosko/config.json')])) return res.status(409).json({ error: 'Ya hay configuración guardada' });
      await redis(['SET', KB('kiosko/config.json'), JSON.stringify(c)]);
      return res.status(200).json({ ok: true });
    }
    // Recupera lo del almacén viejo cuando vuelva a poder leerse, juntándolo con lo nuevo (no borra nada de lo nuevo).
    if (b.a === 'migra' && q === 'dueno') {
      const hecho = {};
      const porId = (v, n) => { const L = (n && Array.isArray(n.lista)) ? n.lista : [], ids = new Set(L.map(x => x && x.id)); return Object.assign({}, v, n || {}, { lista: (v.lista || []).filter(x => x && !ids.has(x.id)).concat(L) }); };
      for (const ruta of ['kiosko/dias.json', 'kiosko/registros.json', 'kiosko/tablon.json', 'kiosko/enlaces.json', 'kiosko/estado.json', 'kiosko/config-log.json', 'kiosko/config-copias.json']) {
        try {
          const viejo = await leerBlob(ruta); if (!viejo) { hecho[ruta] = 'no había'; continue; }
          const nv = JSON.parse((await redis(['GET', KB(ruta)])) || 'null');
          let r;
          if (!nv) r = viejo;
          else if (ruta === 'kiosko/dias.json') r = Object.assign({}, viejo, nv);
          else if (ruta === 'kiosko/estado.json') {
            const hs = new Set((nv.cierres || []).map(x => +x.hasta)), fs = new Set((nv.fichajes || []).map(f => f.p + '|' + f.in));
            r = Object.assign({}, nv, { cierres: (nv.cierres || []).concat((viejo.cierres || []).filter(x => x && !hs.has(+x.hasta))),
              fichajes: (viejo.fichajes || []).filter(f => f && !fs.has(f.p + '|' + f.in)).concat(nv.fichajes || []) });
          } else if (Array.isArray(viejo.lista)) r = porId(viejo, nv);
          else r = nv;
          await redis(['SET', KB(ruta), JSON.stringify(r)]); hecho[ruta] = 'ok';
        } catch (e) { hecho[ruta] = 'error: ' + e.message; }
      }
      return res.status(200).json({ ok: true, hecho });
    }
    if (b.a === 'configCambios' && q === 'dueno') {
      if (JSON.stringify(b).length > 400000) return res.status(413).json({ error: 'Demasiados datos de una vez' });
      const antes = (await leer('kiosko/config.json')) || {};
      const c = JSON.parse(JSON.stringify(antes)), PROT = ['t', 'pedAjuste', 'provProd', 'pedPedido', 'pedLlego', 'pedNuevas'], claves = [];
      const ok = k => typeof k === 'string' && k && !PROT.includes(k) && k.length < 60;
      Object.entries(b.set || {}).forEach(([k, v]) => { if (ok(k)) { c[k] = v; claves.push(k); } });
      (Array.isArray(b.del) ? b.del : []).forEach(k => { if (ok(k)) { delete c[k]; claves.push('-' + k); } });
      Object.entries(b.obj || {}).forEach(([k, m]) => {
        if (!ok(k) || !m || typeof m !== 'object') return;
        if (!c[k] || typeof c[k] !== 'object' || Array.isArray(c[k])) c[k] = {};
        Object.entries(m).forEach(([s, v]) => { if (v === null) delete c[k][s]; else c[k][s] = v; });
        claves.push(k + '(' + Object.keys(m).length + ')');
      });
      Object.entries(b.ids || {}).forEach(([k, m]) => {
        if (!ok(k) || !m || typeof m !== 'object') return;
        const L = Array.isArray(c[k]) ? c[k] : [];
        Object.entries(m).forEach(([id, v]) => {
          const i = L.findIndex(x => x && x.id === id);
          if (v === null) { if (i >= 0) L.splice(i, 1); }
          else if (v && typeof v === 'object') { if (i >= 0) L[i] = v; else L.push(v); }
        });
        c[k] = L; claves.push(k + '[' + Object.keys(m).length + ']');
      });
      if (!Array.isArray(c.camareros)) c.camareros = [];
      c.camareros.forEach(x => {
        if (!x || !x.id) return;
        const prev = (antes.camareros || []).find(y => y && y.id === x.id);
        if (x.quitaClave) delete x.cm;
        else if (x.nuevaClave != null && /^\d{4,8}$/.test(String(x.nuevaClave).trim())) x.cm = huellaCam(C, x.id, x.nuevaClave);
        else if (!x.cm && prev && prev.cm) x.cm = prev.cm;
        delete x.nuevaClave; delete x.quitaClave;
      });
      if (c.horario != null && !Array.isArray(c.horario)) delete c.horario;
      if (JSON.stringify(c).length > 900000) return res.status(413).json({ error: 'La configuración ha crecido demasiado' });
      c.t = Date.now();
      await escribir('kiosko/config.json', c);
      // Registro y copias: si fallan, el guardado ya está hecho.
      try {
        const lg = (await leer('kiosko/config-log.json')) || { lista: [] };
        lg.lista.push({ t: c.t, base: b.base || null, alDia: !b.base || b.base === antes.t, claves: claves.slice(0, 40), disp: String(b.disp || '').slice(0, 40) });
        lg.lista = lg.lista.slice(-400);
        const cp = (await leer('kiosko/config-copias.json')) || { lista: [] };
        cp.lista.push({ t: antes.t || 0, config: antes }); cp.lista = cp.lista.slice(-10);
        await Promise.all([escribir('kiosko/config-log.json', lg), escribir('kiosko/config-copias.json', cp)]);
      } catch (err) { console.error('config-log', err.message); }
      return res.status(200).json({ ok: true, t: c.t, config: c });
    }
    // Antes (hasta el 14 dic 2026) el móvil guardaba la configuración entera con esta acción. Se deja para apps viejas, pero también
    // queda apuntada en el registro para poder ver si una copia vieja pisó algo.
    if (b.a === 'config' && q === 'dueno') {
      try { const lg = (await leer('kiosko/config-log.json')) || { lista: [] }; lg.lista.push({ t: Date.now(), entera: 1, disp: 'app vieja' }); lg.lista = lg.lista.slice(-400); await escribir('kiosko/config-log.json', lg); } catch (err) {}
      const c = b.config;
      if (!c || typeof c !== 'object' || !Array.isArray(c.camareros)) return res.status(400).json({ error: 'Datos no válidos' });
      if (JSON.stringify(c).length > 400000) return res.status(413).json({ error: 'Demasiados datos' });
      // Clave del móvil de cada camarero: llega en claro una sola vez (nuevaClave) y se guarda solo su huella (cm).
      // quitaClave:true la borra. Las huellas que ya había se conservan aunque el panel no las mande.
      const antes = (await leer('kiosko/config.json')) || {};
      c.camareros.forEach(x => {
        if (!x || !x.id) return;
        const prev = (antes.camareros || []).find(y => y && y.id === x.id);
        if (x.quitaClave) delete x.cm;
        else if (x.nuevaClave != null && /^\d{4,8}$/.test(String(x.nuevaClave).trim())) x.cm = huellaCam(C, x.id, x.nuevaClave);
        else if (!x.cm && prev && prev.cm) x.cm = prev.cm;
        delete x.nuevaClave; delete x.quitaClave;
      });
      // Los ajustes del pedido se guardan aparte (a:'pedido'); aquí se conservan los del servidor para no pisar lo que haya cambiado la tablet.
      if (antes.pedAjuste) c.pedAjuste = antes.pedAjuste; else delete c.pedAjuste;
      ['pedPedido', 'pedLlego', 'pedNuevas'].forEach(k => { if (antes[k]) c[k] = antes[k]; else delete c[k]; });
      if (antes.provProd) c.provProd = antes.provProd; else delete c.provProd;
      if (c.horario != null && !Array.isArray(c.horario)) delete c.horario;
      c.t = Date.now();
      await escribir('kiosko/config.json', c);
      return res.status(200).json({ ok: true, t: c.t, camareros: c.camareros });
    }
    return res.status(400).json({ error: 'Acción no válida' });
  } catch (e) {
    return res.status(502).json({ error: e.message || 'Error del servidor' });
  }
};
