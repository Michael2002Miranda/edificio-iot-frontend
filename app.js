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

// Cliente auxiliar: crea usuarios sin cerrar la sesión del administrador.
const sbAlt = CONFIGURADO ? createClient(CFG.SUPABASE_URL, CFG.SUPABASE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, storageKey: "sb-alt" }
}) : null;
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
  perfil: null,       // perfil del usuario que inició sesión
  usuarios: [],       // lista de perfiles (solo admin)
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

  $("#btn-ojo").addEventListener("click", () => {
    const campo = $("#password");
    const mostrar = campo.type === "password";
    campo.type = mostrar ? "text" : "password";
    $("#ojo-abierto").classList.toggle("hidden", mostrar);
    $("#ojo-cerrado").classList.toggle("hidden", !mostrar);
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
  await cargarPerfil();
  suscribir();
  if (!S.cargado) {
    S.cargado = true;
    enlazar();
    setInterval(() => { if (!document.hidden) cargar(); }, 1000);
    setInterval(estadoRapido, 500);
    setInterval(refrescarCamara, 5000);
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
function ledDe(piso, n) {
  const key = `${piso}-${n}`;
  const p = S.pendientes[key];
  if (p) {
    if (Date.now() < p.hasta) return p.valor;
    delete S.pendientes[key];
  }
  const fila = S.luces[piso] || {};
  return !!fila[`led${n}`];
}

function confirmarPendientes() {
  for (const key of Object.keys(S.pendientes)) {
    const [piso, n] = key.split("-");
    const actual = !!(S.luces[piso] && S.luces[piso][`led${n}`]);
    if (actual === S.pendientes[key].valor) delete S.pendientes[key];
  }
}

const tm = {};   // temporizadores para agrupar pulsaciones rápidas

async function cambiarLed(piso, n, on) {
  const key = `${piso}-${n}`;
  S.pendientes[key] = { valor: on, hasta: Date.now() + 13000 };
  pintarLuces();
  pintarPills();
  clearTimeout(tm[key]);
  tm[key] = setTimeout(() => cmd(`led|${piso}|${n}|${on ? 1 : 0}`), 120);
}

function pintarLuces() {
  const ids = idsLuces();
  const cont = $("#lista-luces");

  if (!ids.length) {
    cont.innerHTML = `<p class="muted small-text">Sin piso asignado. Pide al administrador que te asigne uno.</p>`;
    $("#contadorLuces").textContent = "0/0";
    return;
  }

  const AMBIENTES = ["Sala", "Dormitorio", "Cocina"];
  const esAdmin = !S.perfil || S.perfil.rol === "admin";

  if (!esAdmin && ids.length === 1) {
    const id = ids[0];
    cont.innerHTML = `<div class="plano">
      ${[1, 2, 3].map((n, i) => `
        <label class="ambiente amb-${i + 1} ${ledDe(id, n) ? "on" : ""}">
          <input type="checkbox" data-led="${id}" data-n="${n}" ${ledDe(id, n) ? "checked" : ""}>
          <span class="amb-nombre">${AMBIENTES[i]}</span>
          <span class="amb-luz">${ledDe(id, n) ? "Luz encendida" : "Luz apagada"}</span>
        </label>`).join("")}
    </div>`;
  } else {
    cont.innerHTML = ids.map((id) => {
      const encendidos = [1, 2, 3].filter((n) => ledDe(id, n)).length;
      return `<div class="luz-grupo">
        <div class="luz-cabecera">
          <b>Departamento ${id}</b>
          <span>${encendidos}/3 luces</span>
        </div>
        <div class="mini-plano">
          ${[1, 2, 3].map((n, i) => `
            <label class="ambiente mini amb-${i + 1} ${ledDe(id, n) ? "on" : ""}">
              <input type="checkbox" data-led="${id}" data-n="${n}" ${ledDe(id, n) ? "checked" : ""}>
              <span class="amb-nombre">${AMBIENTES[i]}</span>
            </label>`).join("")}
        </div>
      </div>`;
    }).join("");
  }

  cont.querySelectorAll("input[data-led]").forEach((input) => {
    input.addEventListener("change", () =>
      cambiarLed(input.dataset.led, Number(input.dataset.n), input.checked));
  });

  const total = ids.length * 3;
  const n = ids.reduce((acc, id) => acc + [1, 2, 3].filter((k) => ledDe(id, k)).length, 0);
  $("#contadorLuces").textContent = `${n}/${total}`;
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

  const ids = idsLuces();
  const n = ids.reduce((acc, id) => acc + [1, 2, 3].filter((k) => ledDe(id, k)).length, 0);
  const pl = $("#pLuces");
  pl.className = `pill ${n ? "on" : ""}`;
  pl.lastElementChild.textContent = `Luces ${n}/${ids.length * 3}`;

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
  $("#camEstado").textContent = "5 s";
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
  if (tipo === "led") {
    const [, piso, n] = accion.split("|");
    prefijo = `led|${piso}|${n}|`;
  } else if (tipo === "luz") {
    prefijo = `luz|${accion.split("|")[1]}|`;
  }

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
  // Evita que el navegador rellene el formulario de alta con credenciales guardadas.
  const formUsuario = $("#form-usuario");
  if (formUsuario) formUsuario.reset();

  $("#renovar-cancelar").addEventListener("click", cerrarRenovar);
  $("#renovar-guardar").addEventListener("click", guardarRenovar);
  $("#modal-renovar").addEventListener("click", (e) => {
    if (e.target.id === "modal-renovar") cerrarRenovar();
  });

  document.querySelectorAll("[data-cochera]").forEach((b) => {
    b.addEventListener("click", () => {
      const abrir = b.dataset.cochera === "abrir";
      S.cochera = { abierta: abrir };
      S.cocheraHasta = Date.now() + 10000;
      pintarPills();
      clearTimeout(tm.cochera);
      tm.cochera = setTimeout(() => cmd(`cochera|${abrir ? "abrir" : "cerrar"}`), 120);
    });
  });

  $("#btn-alarma").addEventListener("click", () =>
    cmd(`alarma|${S.sistema.alarma_armada ? 0 : 1}`));

  $("#camara").addEventListener("load", () => $("#camara-vacia").classList.add("hidden"));
  $("#camara").addEventListener("error", () => $("#camara-vacia").classList.remove("hidden"));

  // ---- Usuarios ----
  $("#form-usuario").addEventListener("submit", crearUsuario);

  $("#lista-usuarios").addEventListener("change", async (e) => {
    const selRol = e.target.closest("select[data-rol]");
    if (selRol) {
      const id = selRol.dataset.rol;
      if (id === S.perfil?.id && selRol.value !== "admin") {
        toast("No puedes quitarte el rol de administrador", "error");
        await cargarUsuarios();
        return;
      }
      const { error } = await sb.from("perfiles").update({ rol: selRol.value }).eq("id", id);
      if (error) { toast("No se pudo cambiar el rol", "error"); console.warn(error.message); }
      else toast("Rol actualizado");
      await cargarUsuarios();
      return;
    }

    const selPiso = e.target.closest("select[data-piso]");
    if (selPiso) {
      const id = selPiso.dataset.piso;
      const piso = selPiso.value || null;
      const { error } = await sb.from("perfiles").update({ piso }).eq("id", id);
      if (error) { toast("No se pudo asignar el piso", "error"); console.warn(error.message); }
      else toast(piso ? `Piso ${piso} asignado` : "Piso quitado");
      await cargarUsuarios();
    }
  });

  $("#lista-usuarios").addEventListener("click", async (e) => {
    const bRen = e.target.closest("button[data-renovar]");
    if (bRen) {
      abrirRenovar(bRen.dataset.renovar, bRen.dataset.vence, bRen.dataset.nombre);
      return;
    }

    const b = e.target.closest("button[data-activo]");
    if (!b) return;
    const id = b.dataset.activo;
    const activar = b.dataset.estado !== "true";
    if (id === S.perfil?.id && !activar) {
      toast("No puedes desactivar tu propia cuenta", "error");
      return;
    }
    const { error } = await sb.from("perfiles").update({ activo: activar }).eq("id", id);
    if (error) { toast("No se pudo cambiar el estado", "error"); console.warn(error.message); }
    else toast(activar ? "Usuario activado" : "Usuario desactivado");
    await cargarUsuarios();
  });
}

// ---------------------------------------------------------------------
//  USUARIOS
// ---------------------------------------------------------------------
async function cargarPerfil() {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return;

  S.perfil = await q(sb.from("perfiles").select("*").eq("id", user.id).maybeSingle());
  const esAdmin = !!(S.perfil && S.perfil.rol === "admin" && S.perfil.activo);

  $("#card-usuarios").classList.toggle("hidden", !esAdmin);
  aplicarVista(esAdmin);
  if (esAdmin) await cargarUsuarios();
}

function aplicarVista(esAdmin) {
  document.body.classList.toggle("modo-inquilino", !esAdmin);
  pintarLuces();
  pintarPills();
  pintarVence();
}

function pintarVence() {
  const el = $("#miVence");
  if (!el) return;
  const esAdmin = S.perfil && S.perfil.rol === "admin";
  if (esAdmin || !S.perfil || !S.perfil.vence) { el.textContent = ""; return; }

  const [y, m, d] = S.perfil.vence.split("-").map(Number);
  const fin = new Date(y, m - 1, d);
  const dias = Math.ceil((fin - new Date()) / 86400000);
  const fecha = `${String(d).padStart(2, "0")}/${String(m).padStart(2, "0")}/${y}`;

  el.textContent = dias >= 0
    ? `Estadía vence el ${fecha} · quedan ${dias} días`
    : `Estadía vencida el ${fecha}`;
}

function idsLuces() {
  if (!S.perfil || S.perfil.rol === "admin") return ["101", "102", "103"];
  return S.perfil.piso ? [S.perfil.piso] : [];
}

async function cargarUsuarios() {
  const lista = await q(sb.from("perfiles").select("*").order("creado_en", { ascending: true }));
  // Cuentas técnicas (hardware y panel antiguo) no se muestran en Usuarios.
  S.usuarios = (lista || []).filter(
    (u) => !/^(dispositivo|panel)@/i.test(String(u.email || ""))
  );
  pintarUsuarios();
}

function fechaCorta(iso) {
  if (!iso) return "";
  const [y, m, d] = String(iso).split("-");
  return d && m && y ? `${d}/${m}/${y}` : iso;
}

let renovarId = null;

function abrirRenovar(id, vence, nombre) {
  renovarId = id;
  $("#renovar-quien").textContent = nombre ? `${nombre} · vence ${vence ? fechaCorta(vence) : "sin fecha"}` : "—";
  $("#renovar-fecha").value = vence || "";
  $("#modal-renovar").classList.remove("hidden");
}

function cerrarRenovar() {
  $("#modal-renovar").classList.add("hidden");
  renovarId = null;
}

async function guardarRenovar() {
  const fecha = $("#renovar-fecha").value;
  if (!fecha) { toast("Elige una fecha", "error"); return; }
  const { error } = await sb.from("perfiles").update({ vence: fecha }).eq("id", renovarId);
  if (error) { toast("No se pudo guardar la fecha", "error"); console.warn(error.message); return; }
  toast(`Estadía hasta ${fechaCorta(fecha)}`);
  cerrarRenovar();
  await cargarUsuarios();
}

function pintarUsuarios() {
  $("#contadorUsuarios").textContent = S.usuarios.length;
  const cont = $("#lista-usuarios");
  if (!S.usuarios.length) {
    cont.innerHTML = `<p class="muted small-text">Sin usuarios.</p>`;
    return;
  }
  cont.innerHTML = S.usuarios.map((u) => {
    const rolTxt = u.rol === "admin" ? "Admin" : u.rol === "vigilante" ? "Vigilante" : "Inquilino";
    return `
    <div class="usuario-item">
      <div class="usuario-datos">
        <b>${esc(u.nombre)}${u.piso ? ` · ${esc(u.piso)}` : ""}</b>
        <span>${esc(u.email || "—")}</span>
        <span class="fecha">${u.vence ? "vence " + fechaCorta(u.vence) : "sin vencimiento"}</span>
      </div>
      <span class="etiqueta in">${rolTxt}${u.piso ? " · " + esc(u.piso) : ""}</span>
      <button class="ghost small" data-renovar="${u.id}" data-vence="${esc(u.vence || "")}"
              data-nombre="${esc(u.nombre)}"
              title="Elegir hasta qué fecha se queda">Renovar</button>
      <button class="ghost small" data-activo="${u.id}" data-estado="${u.activo}">
        ${u.activo ? "Activo" : "Inactivo"}
      </button>
    </div>`;
  }).join("");
}

async function crearUsuario(e) {
  e.preventDefault();
  if (!S.perfil || S.perfil.rol !== "admin") return;

  const nombre = $("#u-nombre").value.trim();
  const email = $("#u-email").value.trim();
  const pass = $("#u-pass").value;
  const rol = $("#u-rol").value;
  const pisoVal = $("#u-piso").value;
  const piso = pisoVal && pisoVal !== "none" ? pisoVal : null;
  const vence = $("#u-vence").value || null;

  if (!rol) {
    toast("Selecciona el rol", "error");
    return;
  }
  if (!pisoVal) {
    toast("Selecciona el piso (o «Sin piso»)", "error");
    return;
  }
  if (rol === "residente" && !piso) {
    toast("Un inquilino necesita un piso", "error");
    return;
  }

  // Un solo inquilino activo por departamento
  if (rol === "residente" && piso) {
    const { data: ocupados } = await sb.from("perfiles")
      .select("nombre")
      .eq("piso", piso)
      .eq("rol", "residente")
      .eq("activo", true)
      .limit(1);

    if (ocupados && ocupados.length) {
      toast(`El departamento ${piso} ya tiene inquilino: ${ocupados[0].nombre}`, "error");
      return;
    }
  }
  const btn = $("#btn-crear-usuario");

  btn.disabled = true;
  btn.textContent = "Creando…";

  const { data, error } = await sbAlt.auth.signUp({
    email,
    password: pass,
    options: { data: { nombre, piso } }
  });

  btn.disabled = false;
  btn.textContent = "Crear usuario";

  if (error) {
    toast(error.message.includes("already")
      ? "Ese correo ya está registrado"
      : "No se pudo crear el usuario", "error");
    console.warn(error.message);
    return;
  }

  // El trigger ya creó el perfil; le aplicamos el rol y el piso elegidos.
  await sb.from("perfiles").update({ rol, piso, vence }).eq("email", email);

  if (data.user && !data.session) {
    toast("Usuario creado. Confirma el correo para que pueda ingresar.");
  } else {
    toast("Usuario creado");
  }

  $("#form-usuario").reset();
  await cargarUsuarios();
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
