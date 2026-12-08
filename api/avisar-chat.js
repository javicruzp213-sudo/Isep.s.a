// Vercel Serverless Function: avisa por push cuando hay un MENSAJE NUEVO en el chat de un folio
// (texto, foto, video, PDF o documento), aunque la otra persona tenga la app cerrada.
//   · Si escribe el CLIENTE  -> push al TÉCNICO asignado  (tecnicos/{uid}.fcmToken)
//   · Si escribe el TÉCNICO  -> push al CLIENTE           (solicitudes/{folio}.fcmToken / fcmTokens / dispositivos)
// Variables de entorno: FIREBASE_SERVICE_ACCOUNT (la misma de las demás funciones). ORIGENES_EXTRA (opcional).
// Seguridad (igual que avisar-cambio): no se confía en lo que manda el navegador. Se lee el último mensaje
// directo de Firestore, se comprueba que sea reciente, que venga de quien dice y que no se haya avisado ya.
// El texto del aviso sale del mensaje guardado, nunca del cuerpo de la petición.
const admin = require('firebase-admin');

if (!admin.apps.length) {
  const cuenta = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  if (cuenta.private_key) cuenta.private_key = cuenta.private_key.replace(/\\n/g, '\n');
  admin.initializeApp({ credential: admin.credential.cert(cuenta) });
}

const SITIO_TECNICO = 'https://tecnicosisep.netlify.app/';
const SITIO_CLIENTE = 'https://isep-s-a.vercel.app/';
const ORIGENES_PERMITIDOS = [
  'https://isep-s-a.vercel.app',
  'https://tecnicosisep.netlify.app',
  ...(process.env.ORIGENES_EXTRA || '').split(',').map(s => s.trim().replace(/\/$/, '')).filter(Boolean)
];
const TOKEN_INVALIDO = ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'];

function resumen(m) {
  const a = m.adjunto;
  const t = String(m.texto || '').replace(/\s+/g, ' ').trim();
  if (!a) return t.slice(0, 120);
  const e = a.tipo === 'imagen' ? '📷 Foto' : a.tipo === 'video' ? '🎥 Video' : a.tipo === 'pdf' ? '📄 PDF' : '📎 Documento';
  return (t ? `${e} · ${t}` : e).slice(0, 120);
}

module.exports = async (req, res) => {
  const origin = req.headers.origin;
  if (origin && ORIGENES_PERMITIDOS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido' });

  try {
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
    const folio = String((body && body.folio) || '').trim().toUpperCase();
    const de = body && body.de;
    if (!/^[A-Z0-9-]{6,40}$/.test(folio)) return res.status(400).json({ error: 'Folio no válido' });
    if (de !== 'cliente' && de !== 'tecnico') return res.status(400).json({ error: 'Remitente no válido' });

    const db = admin.firestore();
    const ref = db.collection('solicitudes').doc(folio);

    // Último mensaje guardado en Firestore (la fuente de verdad).
    const ult = await ref.collection('chat').orderBy('creadoEn', 'desc').limit(1).get();
    if (ult.empty) return res.status(200).json({ enviado: false, motivo: 'No hay mensajes' });
    const mdoc = ult.docs[0], m = mdoc.data();
    if (m.de !== de) return res.status(200).json({ enviado: false, motivo: 'El último mensaje no es de ese remitente' });
    if (Math.abs(Date.now() - (Number(m.creadoEn) || 0)) > 5 * 60 * 1000) return res.status(200).json({ enviado: false, motivo: 'El mensaje ya no es reciente' });

    // Transacción: un aviso por mensaje y como máximo uno cada 15 s por folio y dirección.
    const marca = de === 'cliente' ? 'avisoChatCliente' : 'avisoChatTecnico';
    const decision = await db.runTransaction(async t => {
      const s = await t.get(ref);
      if (!s.exists) return { motivo: 'Folio no encontrado' };
      const d = s.data(), ahora = Date.now();
      if (d.cancelada === true) return { motivo: 'La solicitud está cancelada' };
      if (!d.tecnicoUid) return { motivo: 'El folio no tiene técnico asignado' };
      if (d[marca + 'Mid'] === mdoc.id) return { motivo: 'Ese mensaje ya se avisó' };
      if (ahora - (Number(d[marca + 'At']) || 0) < 15 * 1000) return { motivo: 'Se avisó hace menos de 15 segundos' };
      t.update(ref, { [marca + 'Mid']: mdoc.id, [marca + 'At']: ahora });
      return { d };
    });
    if (!decision.d) return res.status(200).json({ enviado: false, motivo: decision.motivo });
    const d = decision.d;
    const texto = resumen(m);

    // A quién se le avisa y con qué enlace.
    let tokens = [], titulo, enlace, icono, quitar;
    if (de === 'cliente') {
      const refTec = db.collection('tecnicos').doc(d.tecnicoUid), tec = await refTec.get();
      const tk = tec.exists ? tec.data().fcmToken : null;
      if (tk) tokens.push(tk);
      titulo = `ISEP · Mensaje del cliente · Folio ${folio}`;
      enlace = SITIO_TECNICO; icono = `${SITIO_TECNICO}icon-192.png`;
      quitar = async () => { await refTec.update({ fcmToken: admin.firestore.FieldValue.delete() }); };
    } else {
      if (typeof d.fcmToken === 'string' && d.fcmToken) tokens.push(d.fcmToken);
      if (Array.isArray(d.fcmTokens)) d.fcmTokens.forEach(x => { if (typeof x === 'string' && x) tokens.push(x); });
      try {
        const q = await db.collection('dispositivos').where('folios', 'array-contains', folio).limit(5).get();
        q.forEach(x => { const tk = x.data().token || x.id; if (tk) tokens.push(tk); });
      } catch (e) { /* si falla la consulta, se usan los tokens del folio */ }
      titulo = `ISEP · Mensaje de tu técnico · Folio ${folio}`;
      enlace = SITIO_CLIENTE; icono = `${SITIO_CLIENTE}icon-192.png`;
      quitar = null;
    }
    tokens = [...new Set(tokens)].slice(0, 6);
    if (!tokens.length) return res.status(200).json({ enviado: false, motivo: 'La otra persona no activó notificaciones' });

    let enviados = 0;
    for (const token of tokens) {
      try {
        await admin.messaging().send({
          token,
          notification: { title: titulo, body: texto },
          webpush: {
            notification: { icon: icono, tag: `chat-${folio}`, renotify: true, vibrate: [200, 100, 200] },
            fcmOptions: { link: enlace }
          }
        });
        enviados++;
      } catch (e) {
        if (TOKEN_INVALIDO.includes(e.code)) {
          try {
            if (quitar) await quitar();
            else {
              await db.collection('dispositivos').doc(token).delete().catch(() => {});
              if (d.fcmToken === token) await ref.update({ fcmToken: admin.firestore.FieldValue.delete() });
            }
          } catch (_) {}
        } else { console.error('avisar-chat envío', e.code || e.message); }
      }
    }
    return res.status(200).json({ enviado: enviados > 0, enviados });
  } catch (e) {
    console.error('avisar-chat error', e);
    return res.status(500).json({ error: e.code || e.message });
  }
};
