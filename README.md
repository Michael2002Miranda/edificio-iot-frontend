# Edificio Los Álamos · Frontend

Panel web estático (HTML + CSS + JS) que habla directo con Supabase.
No necesita build, ni Node, ni servidor propio.

## Archivos

```
index.html      estructura
styles.css      diseño responsive
app.js          lógica (login, datos, realtime, comandos)
config.js       URL y clave publicable de Supabase
vercel.json     configuración de despliegue
```

## Probar en local

Abre `index.html` con doble clic. Si el navegador bloquea módulos por `file://`,
sirve la carpeta con:

```bash
python -m http.server 5173
```

y entra a `http://localhost:5173`.

## Desplegar en Vercel

1. Sube el repo a GitHub.
2. vercel.com -> Add New -> Project -> importa el repo.
3. Framework Preset: **Other**. Build Command: vacío. Output Directory: `.`
4. Deploy.

## Desplegar en Netlify (más rápido)

1. netlify.com/drop
2. Arrastra la carpeta `edificio-iot-frontend`.
3. Te da una URL pública al instante.

## Login

Usa el usuario `panel@edificio-iot.com` creado en Supabase (Authentication -> Users).
