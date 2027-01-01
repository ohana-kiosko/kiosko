// Panel del kiosko como aplicación instalada (1 ene 2027): Ohana Kiosco en el ordenador o el móvil.
// No guarda nada: todo se pide siempre a internet, así la app instalada es siempre la última versión publicada
// y los datos son los mismos que en el resto de aparatos (la misma base del servidor).
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',()=>{});
