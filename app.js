/* =====================================================================
   Panel IoT · Edificio Los Álamos
   Frontend estático que habla directo con Supabase.
   ===================================================================== */

import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";

const CFG = window.APP_CONFIG || {};
const CONFIGURADO =
  CFG.SUPABASE_URL && CFG.SUPABASE_KEY &&
  !CFG.SUPABASE_URL.includes("TU-") && !CFG.SUPABASE_KEY.includes("TU-");

const sb = CONFIGURADO ? createClient(CFG.SUPABASE_URL, CFG.SUPABASE_KEY) : null;
const DISP = CFG.DISPOSITIVO || "esp32-casa";

const S = {
  luces: {},          // { "101": { encendido } }
  pendientes: {},     // { "101": { valor, hasta } }  comandos sin confirmar
  puerta: { abierta: false },
  cochera: { abierta: false },
  cocheraHasta: 0,
  sistema: { alarma_armada: true },
  alarmas: [],
  eventos: [],
  dispositivo: null,
  canal: null,
  cargado: false
};

// ---------------------------------------------------------------------
const $ = (s) => document.querySelector(s);

const horaFmt = new Intl.DateTimeFormat("es-PE", {
  hour: "2-digit", minute: "2-digit", second: "2-digit",
  hour12: false, timeZone: "America/Lima"
});

function hora(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return isNaN(d) ? "—" : horaFmt.format(d);
}

function esc(t) {
  return String(t ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function toast(msg, tipo = "ok") {
  const el = $("#toast");
  el.textContent = msg;
  el.className = `toast show ${tipo === "error" ? "error" : ""}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (el.className = "toast"), 2800);
}

function mostrar(id) {
  ["login", "app", "config-error"].forEach((x) => $("#" + x).classList.add("hidden"));
  $("#" + id).classList.remove("hidden");
}

async function q(promesa) {
  const { data, error } = await promesa;
  if (error) { console.warn(error.message); return null; }
  return data;
}

// ---------------------------------------------------------------------
async function iniciar() {
  if (!CONFIGURADO) { mostrar("config-error"); return; }

  const { data } = await sb.auth.getSession();
  if (data.session) await entrar();
  else mostrar("login");

  sb.auth.onAuthStateChange((_e, sesion) => {
    setTimeout(() => { if (sesion) entrar(); else mostrar("login"); }, 0);
  });

  $("#form-login").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#btn-entrar");
    const err = $("#login-error");
    btn.disabled = true; btn.textContent = "Ingresando…";
    err.classList.add("hidden");

    const { error } = await sb.auth.signInWithPassword({
      email: $("#email").value.trim(),
      password: $("#password").value
    });

    btn.disabled = false; btn.textContent = "Ingresar";
    if (error) {
      err.textContent = "Correo o contraseña incorrectos.";
      err.classList.remove("hidden");
    }
  });

  $("#btn-salir").addEventListener("click", async () => {
    if (S.canal) { await sb.removeChannel(S.canal); S.canal = null; }
    await sb.auth.signOut();
  });
}

async function entrar() {
  mostrar("app");
  await cargar();
  suscribir();
  if (!S.cargado) {
    S.cargado = true;
    enlazar();
    setInterval(() => { if (!document.hidden) cargar(); }, 1500);
    setInterval(estadoRapido, 800);
    setInterval(refrescarCamara, 6000);
    setInterval(reloj, 1000);
    reloj();
  }
}

// ---------------------------------------------------------------------
async function cargar() {
  const [ilu, pue, coc, sis, ala, eve, dis] = await Promise.all([
    q(sb.from("iluminacion").select("*")),
    q(sb.from("puerta").select("*").eq("id", 1).maybeSingle()),
    q(sb.from("cochera").select("*").eq("id", 1).maybeSingle()),
    q(sb.from("sistema").select("*").eq("id", 1).maybeSingle()),
    q(sb.from("alarmas").select("*").eq("activa", true).order("creada_en", { ascending: false })),
    q(sb.from("eventos").select("*").order("creado_en", { ascending: false }).limit(30)),
    q(sb.from("dispositivos").select("*").eq("id", DISP).maybeSingle())
  ]);

  if (ilu) { S.luces = {}; ilu.forEach((l) => (S.luces[l.departamento_id] = l)); }
  confirmarPendientes();
  if (pue) S.puerta = pue;
  if (coc) { if (Date.now() > S.cocheraHasta) S.cochera = coc; }
  if (sis) S.sistema = sis;
  if (ala) S.alarmas = ala;
  if (eve) S.eventos = eve;
  if (dis) S.dispositivo = dis;

  pintarTodo();
}

function pintarTodo() {
  pintarLuces();
  pintarPills();
  pintarEventos();
  pintarUltima();
  pintarCamara();
}

// ---------------------------------------------------------------------
function luzDe(id) {
  const p = S.pendientes[id];
  if (p) {
    if (Date.now() < p.hasta) return p.valor;
    delete S.pendientes[id];
  }
  return !!(S.luces[id] && S.luces[id].encendido);
}

function confirmarPendientes() {
  for (const id of Object.keys(S.pendientes)) {
    const actual = !!(S.luces[id] && S.luces[id].encendido);
    if (actual === S.pendientes[id].valor) delete S.pendientes[id];
  }
}

const tm = {};   // temporizadores para agrupar pulsaciones rápidas

async function cambiarLuz(id, on) {
  S.pendientes[id] = { valor: on, hasta: Date.now() + 13000 };
  pintarLuces();
  pintarPills();
  clearTimeout(tm["luz" + id]);
  tm["luz" + id] = setTimeout(() => cmd(`luz|${id}|${on ? 1 : 0}`), 350);
}

async function cambiarTodas(on) {
  ["101", "102", "103"].forEach((id) => {
    S.pendientes[id] = { valor: on, hasta: Date.now() + 13000 };
  });
  pintarLuces();
  pintarPills();
  clearTimeout(tm.todas);
  tm.todas = setTimeout(() => cmd(`todas|${on ? 1 : 0}`), 350);
}

function pintarLuces() {
  const ids = ["101", "102", "103"];
  const cont = $("#lista-luces");
  cont.innerHTML = ids.map((id) => {
    const on = luzDe(id);
    return `<div class="luz-item">
      <div><b>Departamento ${id}</b><span>${on ? "Encendida" : "Apagada"}</span></div>
      <label class="sw"><input type="checkbox" data-luz="${id}" ${on ? "checked" : ""}>
      <span class="track"></span></label>
    </div>`;
  }).join("");

  cont.querySelectorAll("input[data-luz]").forEach((input) => {
    input.addEventListener("change", () =>
      cambiarLuz(input.dataset.luz, input.checked));
  });

  const n = ids.filter((id) => luzDe(id)).length;
  $("#contadorLuces").textContent = `${n}/3`;
  $("#btn-todas").textContent = n ? "Apagar todas" : "Encender todas";
}

function pintarPills() {
  const enLinea = S.dispositivo && S.dispositivo.ultima_conexion &&
    (Date.now() - new Date(S.dispositivo.ultima_conexion).getTime() < 90000);

  const pn = $("#pNodo");
  pn.className = `pill ${enLinea ? "on" : "bad"}`;
  pn.lastElementChild.textContent = enLinea ? "Nodo en línea" : "Nodo sin conexión";

  const pp = $("#pPuerta");
  pp.className = `pill ${S.puerta.abierta ? "bad" : "on"}`;
  pp.lastElementChild.textContent = S.puerta.abierta ? "Puerta abierta" : "Puerta cerrada";

  const pa = $("#pAlarma");
  pa.className = `pill ${S.alarmas.length ? "bad" : "on"}`;
  pa.lastElementChild.textContent = S.alarmas.length ? "ALARMA" : "Alarma OK";

  const n = ["101", "102", "103"].filter((id) => luzDe(id)).length;
  const pl = $("#pLuces");
  pl.className = `pill ${n ? "on" : ""}`;
  pl.lastElementChild.textContent = `Luces ${n}/3`;

  const pc = $("#pCochera");
  pc.className = `pill ${S.cochera.abierta ? "on" : ""}`;
  pc.lastElementChild.textContent = S.cochera.abierta ? "Cochera abierta" : "Cochera cerrada";

  $("#txtCochera").textContent = S.cochera.abierta ? "Abierta" : "Cerrada";

  const bAbrir = $("#btn-cochera-abrir");
  const bCerrar = $("#btn-cochera-cerrar");
  if (bAbrir && bCerrar) {
    bAbrir.className = `small ${S.cochera.abierta ? "primary" : "ghost"}`;
    bCerrar.className = `small ${S.cochera.abierta ? "ghost" : "primary"}`;
  }

  const ep = $("#estadoPuerta");
  if (ep) {
    ep.textContent = S.puerta.abierta ? "Abierta" : "Cerrada";
    ep.className = `estado ${S.puerta.abierta ? "abierta" : "cerrada"}`;
  }

  $("#txtAlarma").textContent = S.sistema.alarma_armada ? "Activada" : "Desactivada";
  $("#btn-alarma").textContent = S.sistema.alarma_armada ? "Desactivar" : "Activar";
}

function pintarEventos() {
  const cuerpo = $("#eventos");
  $("#contadorEventos").textContent = S.eventos.length;

  cuerpo.innerHTML = S.eventos.map((e) => {
    const t = tipoDe(e.tipo);
    return `<tr>
      <td class="hora">${hora(e.creado_en)}</td>
      <td><span class="etiqueta ${t.clase}">${t.texto}</span></td>
      <td>${esc(e.detalle) || "—"}</td>
      <td>${esc(e.uid) || "—"}</td>
    </tr>`;
  }).join("") || `<tr><td colspan="4" class="muted" style="text-align:center;padding:20px">Sin eventos</td></tr>`;
}

function tipoDe(tipo) {
  const t = String(tipo || "");
  if (t.includes("ALARMA")) return { texto: "Alarma", clase: "al" };
  if (t.includes("OK")) return { texto: "Acceso permitido", clase: "ok" };
  if (t.includes("DENEG")) return { texto: "Acceso denegado", clase: "no" };
  if (t.includes("COCHERA")) return { texto: "Cochera", clase: "in" };
  if (t.includes("LUZ")) return { texto: "Iluminación", clase: "in" };
  if (t.includes("PUERTA")) return { texto: "Puerta", clase: "in" };
  if (t.includes("REMOTO")) return { texto: "Remoto", clase: "in" };
  return { texto: t || "Evento", clase: "nu" };
}

function pintarUltima() {
  const acceso = S.eventos.find((e) => String(e.tipo).startsWith("ACCESO"));
  $("#uid").textContent = acceso && acceso.uid ? acceso.uid : "—";
  $("#uidEstado").textContent = acceso
    ? (String(acceso.tipo).includes("OK") ? "Autorizada" : "Denegada")
    : "Sin lecturas";

  const d = S.dispositivo;
  $("#nodoInfo").textContent = d
    ? `Nodo ${d.id} · ${d.ultima_conexion ? "visto " + hace(d.ultima_conexion) : "sin latido"}`
    : "Nodo sin datos";
}

function hace(iso) {
  if (!iso) return "nunca";
  const seg = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (!Number.isFinite(seg)) return "—";
  if (seg < 60) return `hace ${seg} s`;
  if (seg < 3600) return `hace ${Math.round(seg / 60)} min`;
  return `hace ${Math.round(seg / 3600)} h`;
}

// ---------------------------------------------------------------------
function pintarCamara() {
  const img = $("#camara");
  if (!img.src) refrescarCamara();
  $("#camEstado").textContent = "10 s";
}

function refrescarCamara() {
  const img = $("#camara");
  const url = `${CFG.SUPABASE_URL}/storage/v1/object/public/camara/ultima.jpg?t=${Date.now()}`;
  img.src = url;
  $("#camPie").textContent = "Última captura · se actualiza cada 5 s";
}

// Consulta ligera: solo puerta y cochera, para reflejarlas casi al instante
async function estadoRapido() {
  if (document.hidden) return;
  const p = await q(sb.from("puerta").select("abierta").eq("id", 1).maybeSingle());
  if (p && p.abierta !== S.puerta.abierta) {
    S.puerta = p;
    pintarPills();
  }
  if (Date.now() > S.cocheraHasta) {
    const c = await q(sb.from("cochera").select("abierta").eq("id", 1).maybeSingle());
    if (c && c.abierta !== S.cochera.abierta) {
      S.cochera = c;
      pintarPills();
    }
  }
}

// ---------------------------------------------------------------------
async function cmd(accion) {
  const tipo = accion.split("|")[0];
  let prefijo = `${tipo}|`;
  if (tipo === "luz") prefijo = `luz|${accion.split("|")[1]}|`;

  // Borra comandos pendientes del mismo tipo para que no se acumulen
  await sb.from("comandos").delete()
    .eq("dispositivo_id", DISP)
    .eq("estado", "pendiente")
    .like("accion", `${prefijo}%`);

  const { error } = await sb.from("comandos").insert({
    dispositivo_id: DISP,
    accion
  });
  if (error) {
    toast("No se pudo enviar el comando", "error");
    console.warn(error.message);
  } else {
    toast("Comando enviado");
  }
}

function enlazar() {
  $("#btn-todas").addEventListener("click", () => {
    const n = ["101", "102", "103"].filter((id) => luzDe(id)).length;
    cambiarTodas(n === 0);
  });

  document.querySelectorAll("[data-cochera]").forEach((b) => {
    b.addEventListener("click", () => {
      const abrir = b.dataset.cochera === "abrir";
      S.cochera = { abierta: abrir };
      S.cocheraHasta = Date.now() + 10000;
      pintarPills();
      clearTimeout(tm.cochera);
      tm.cochera = setTimeout(() => cmd(`cochera|${abrir ? "abrir" : "cerrar"}`), 350);
    });
  });

  $("#btn-alarma").addEventListener("click", () =>
    cmd(`alarma|${S.sistema.alarma_armada ? 0 : 1}`));

  $("#camara").addEventListener("load", () => $("#camara-vacia").classList.add("hidden"));
  $("#camara").addEventListener("error", () => $("#camara-vacia").classList.remove("hidden"));
}

// ---------------------------------------------------------------------
function suscribir() {
  if (S.canal) return;

  S.canal = sb.channel("panel")
    .on("postgres_changes", { event: "*", schema: "public", table: "iluminacion" }, ({ new: f }) => {
      if (f) {
        S.luces[f.departamento_id] = f;
        confirmarPendientes();
        pintarLuces();
        pintarPills();
      }
    })
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "puerta" }, ({ new: f }) => {
      if (f) { S.puerta = f; pintarPills(); }
    })
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "cochera" }, ({ new: f }) => {
      if (f && Date.now() > S.cocheraHasta) { S.cochera = f; pintarPills(); }
    })
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "sistema" }, ({ new: f }) => {
      if (f) { S.sistema = f; pintarPills(); }
    })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "eventos" }, ({ new: e }) => {
      if (!e) return;
      S.eventos.unshift(e);
      if (S.eventos.length > 30) S.eventos.pop();
      pintarEventos();
      pintarUltima();
      if (String(e.tipo).includes("ALARMA")) toast("¡Alerta de intrusión!", "error");
    })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "alarmas" }, ({ new: a }) => {
      if (a && a.activa) { S.alarmas.unshift(a); pintarPills(); }
    })
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "alarmas" }, ({ new: a }) => {
      if (!a) return;
      S.alarmas = a.activa ? S.alarmas.map(x => x.id === a.id ? a : x) : S.alarmas.filter(x => x.id !== a.id);
      pintarPills();
    })
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "dispositivos" }, ({ new: d }) => {
      if (d) { S.dispositivo = d; pintarPills(); pintarUltima(); }
    })
    .subscribe();
}

function reloj() {
  const d = new Date();
  $("#footerHora").textContent = d.toLocaleString("es-PE", {
    weekday: "short", day: "2-digit", month: "short",
    hour: "2-digit", minute: "2-digit", timeZone: "America/Lima"
  });
}

// ---------------------------------------------------------------------
iniciar();
