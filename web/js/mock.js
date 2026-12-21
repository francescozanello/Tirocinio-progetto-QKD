// Simulazione del backend.
//
// Il backend verrà fornito più avanti. Finché non c'è, questo file ne fa le veci: risponde alle
// richieste dell'interfaccia (app.js) con dati e tempi inventati ma realistici, presi dal paper
// (tabelle 2 e 3, sezione 5), e mostra in cima alla pagina la barra "Demo".
//
// app.js non sa se dall'altra parte c'è questa simulazione o il backend vero: usa solo l'oggetto
// window.QkdBackend descritto qui sotto. Quando arriverà il backend:
//   1. si scrive un file nuovo (per esempio js/backend.js) con le stesse funzioni e gli stessi
//      eventi, che parla con il backend vero;
//   2. in index.html si carica quel file al posto di questo.
//
// FUNZIONI. Tutte, tranne on ed estimate, restituiscono una Promise ("promessa"): la risposta
// arriva più tardi, in .then(...) se va bene e in .catch(...) se va male.
//   on(evento, funzione)               ascolta un evento (elenco più sotto)
//   loadEnrollment()                   carica l'iscrizione salvata          -> { user, text }
//   enrollFromMiddleware(cartella, id) iscrizione dal middleware            -> { user, text }
//   enrollFromBlob(codice)             iscrizione da un codice base64       -> { user, text }
//   start(config)                      avvia: cartella, cronologia e pad    -> { files, history, pad }
//   estimate(tipo, byte, livello)      costo stimato di un invio (subito)   -> { padSend, seconds }
//   sendMessage(testo, livello)        invia un messaggio in chat
//   sendChatFile(file, livello)        invia un file in chat
//   saveReceivedFile(id)               salva un file ricevuto in chat
//   sendFile(percorso, byte, livello)  invia un file della cartella
//   setFileLevel(percorso, livello)    cambia il livello di un file
//   deleteFile(percorso, livello)      elimina un file, anche dal peer
//   changeFolder(percorso)             cambia la cartella condivisa
//   openFolder()                       apre la cartella sul computer
// Se una richiesta fallisce, la Promise è rifiutata con { code, text }: text è il motivo da
// mostrare, code uno di: "pad", "l2-limit", "ticket", "connection", "invalid", "unavailable".
// Con code "pad" ci sono anche needed e remaining (byte di pad necessari e rimasti).
//
// EVENTI (arrivano quando succede qualcosa dall'altra parte):
//   "connection"  { state }  "waiting" (attendo il peer), "connecting", "connected" o "lost"
//   "pad"         { remaining, total }  byte di pad L1 rimasti e totali
//   "message"     { level, claimedLevel, text, file }  messaggio ricevuto dal peer. level è il
//                 livello ATTESTATO dal middleware; claimedLevel quello scritto dal mittente
//                 (paper, sezione 4.1). file, se c'è: { id, name, size }
//   "rejected"    { from }  elemento rifiutato: il mittente non è il peer atteso
//   "unreadable"  { level, text }  elemento ricevuto che non si può aprire, con il motivo
//   "file-level"  { path, level }  il peer ha cambiato il livello di un file
//   "file-added"  { path, size, level, mtime }  il peer ha aggiunto un file alla cartella

(function () {
  "use strict";

  // --- Eventi ---

  var listeners = {};

  function on(name, fn) {
    (listeners[name] = listeners[name] || []).push(fn);
  }

  function emit(name, data) {
    (listeners[name] || []).forEach(function (fn) {
      fn(data);
    });
  }

  // Una Promise che si risolve dopo ms millisecondi
  function wait(ms) {
    return new Promise(function (resolve) {
      window.setTimeout(resolve, ms);
    });
  }

  // --- Motivi di fallimento (paper: sezioni 2.2, 2.3 e 3.3) ---

  var REASONS = {
    pad: "Pad L1 insufficiente",
    "l2-limit": "Limite di messaggi L2 esaurito",
    ticket: "Ticket scaduto",
    connection: "Connessione persa"
  };

  function failure(code, extra) {
    var error = { code: code, text: REASONS[code] };
    Object.keys(extra || {}).forEach(function (key) {
      error[key] = extra[key];
    });
    return error;
  }

  // --- Costi (paper, sezione 5 e tabelle 2 e 3) ---
  // A L1 servono ceil((byte + 32) / 32) chiavi da 32 byte, più una chiave del ticket ogni 256.
  // Dalle misure della tabella 3: circa 68 byte di pad per chiave a chi invia (più 150 fissi),
  // circa 46 a chi riceve (più 60), e circa 0,37 secondi per chiave (più 0,3 fissi).
  // Esempi: messaggio da 32 B -> 3 chiavi, 0,35 KiB, 1,4 s; file da 1 KiB -> 52 chiavi, 3,6 KiB, 20 s.
  // L2 e L3: 2 chiavi, niente pad, circa 1,1 s qualunque sia la dimensione.

  var PAD_TOTAL = 32768;  // metà "dal middleware a te" del pad predefinito da 64 KiB: è quella che si esaurisce
  var pad = 24678;        // pad rimasto all'inizio della demo

  // Nella cartella (e per i file in chat) un file viaggia come testo base64 dentro JSON:
  // circa un terzo più grande, più circa 220 byte di dati sul file.
  function wireBytes(kind, bytes) {
    return kind === "message" ? bytes : Math.ceil(bytes * 4 / 3) + 220;
  }

  function estimate(kind, bytes, level) {
    if (level !== 1) {
      return { padSend: 0, padReceive: 0, seconds: 1.1 };
    }
    var payloadKeys = Math.ceil((wireBytes(kind, bytes) + 32) / 32);
    var keys = payloadKeys + Math.ceil(payloadKeys / 256);
    return { padSend: 68 * keys + 150, padReceive: 46 * keys + 60, seconds: 0.3 + 0.37 * keys };
  }

  function emitPad() {
    emit("pad", { remaining: pad, total: PAD_TOTAL });
  }

  // --- Stato della simulazione ---

  var config = null;      // la configurazione ricevuta da start()
  var connected = false;
  var files = {};         // percorso -> livello: serve per simulare le azioni del peer
  var received = {};      // id -> { name, blob }: i file ricevuti in chat, da salvare
  var forced = null;      // "ticket" o "l2-limit": il prossimo invio fallirà con questo motivo
  var transfers = [];     // invii in corso: se cade la connessione falliscono tutti

  // Un invio: controlla la connessione e il pad PRIMA di prelevare le chiavi (paper, sezione 3.1:
  // le chiavi prelevate non si possono restituire), spende il pad e poi aspetta il tempo stimato.
  function transfer(kind, bytes, level) {
    if (!connected) {
      return Promise.reject(failure("connection"));
    }
    var cost = estimate(kind, bytes, level);
    if (cost.padSend > pad) {
      return Promise.reject(failure("pad", { needed: cost.padSend, remaining: pad }));
    }
    // Un fallimento forzato dal menu della demo. Il limite L2 vale solo per L2 (L3 non lo consuma).
    var forcedNow = forced === "ticket" || (forced === "l2-limit" && level === 2) ? forced : null;
    if (forcedNow) {
      forced = null;
    }
    if (cost.padSend > 0) {
      pad -= cost.padSend;
      emitPad();
    }
    return new Promise(function (resolve, reject) {
      var item = { reject: reject };
      transfers.push(item);
      window.setTimeout(function () {
        transfers.splice(transfers.indexOf(item), 1);
        if (forcedNow) {
          reject(failure(forcedNow));
        } else if (!connected) {
          reject(failure("connection"));
        } else {
          resolve();
        }
      }, cost.seconds * 1000);
    });
  }

  // --- Il peer (simulato) ---

  function peerName() {
    return config ? config.peerUser : "il peer";
  }

  // Riceve un elemento dal peer: a L1 aprirlo consuma pad, e se non basta non si apre
  // (paper, sezione 3.1: il destinatario controlla prima di riscattare i ticket).
  function receive(kind, bytes, level, deliver) {
    if (!connected) {
      return;
    }
    var cost = estimate(kind, bytes, level).padReceive;
    if (cost > pad) {
      emit("unreadable", { level: level, text: REASONS.pad });
      return;
    }
    if (cost > 0) {
      pad -= cost;
      emitPad();
    }
    deliver();
  }

  function utf8Length(text) {
    return new TextEncoder().encode(text).length;
  }

  // Il peer risponde da solo a ogni messaggio, allo stesso livello
  function peerReply(level) {
    var text = "Ricevuto! (risposta simulata)";
    window.setTimeout(function () {
      receive("message", utf8Length(text), level, function () {
        emit("message", { level: level, claimedLevel: level, text: text });
      });
    }, 1200);
  }

  // Un file ricevuto in chat: il contenuto è un testo finto, ma si può salvare davvero
  var nextFileId = 1;

  function makeReceivedFile(name, size) {
    var id = "f" + nextFileId++;
    received[id] = { name: name, blob: new Blob(["File di esempio della demo: il contenuto vero arriverà dal backend.\n"], { type: "text/plain" }) };
    return { id: id, name: name, size: size };
  }

  // --- Iscrizione ---

  function enrolled(user) {
    return wait(700).then(function () {
      return { user: user, text: "Iscrizione caricata (simulazione)" };
    });
  }

  function loadEnrollment() {
    return enrolled("alice");
  }

  function enrollFromMiddleware(dir, user) {
    return enrolled(user);
  }

  function enrollFromBlob(blob) {
    // Un codice base64 contiene solo lettere, cifre, + / e = finale; atob() lo decodifica
    // e lancia un errore se lunghezza o caratteri non vanno bene.
    try {
      if (!/^[A-Za-z0-9+/\s]+={0,2}$/.test(blob)) {
        throw new Error("caratteri non validi");
      }
      window.atob(blob.replace(/\s/g, ""));
    } catch (e) {
      return Promise.reject({ code: "invalid", text: "Codice non valido: non è nel formato base64." });
    }
    return enrolled("alice");
  }

  // --- Avvio e connessione ---

  function connect() {
    emit("connection", { state: config.isHost ? "waiting" : "connecting" });
    window.setTimeout(function () {
      connected = true;
      emit("connection", { state: "connected" });
    }, 1500);
  }

  function minutesAgo(minutes) {
    return new Date(Date.now() - minutes * 60000);
  }

  function start(newConfig) {
    config = newConfig;
    var me = config.myUser;
    showDemoMenu();

    // Dati di esempio, con i nomi scelti nella configurazione
    var sample = [
      { path: "hello_from_" + me + ".txt", size: 97, level: 2, setBy: "me", state: "ok", mtime: new Date(2026, 9, 30, 23, 40, 55) },
      { path: "jdk-27_windows-x64_bin.exe", size: 196700000, level: 3, setBy: "peer", state: "ok", mtime: new Date(2026, 9, 27, 17, 36, 38) },
      { path: "users.json", size: 764, level: 1, setBy: "me", state: "ok", mtime: new Date(2026, 9, 27, 11, 15, 41) },
      // 48 KB a L1: più dei circa 11 KiB di file che un pad predefinito può inviare (paper, sezione 5)
      { path: "chiavi_backup.zip", size: 49152, level: 1, setBy: "me", state: "failed", reason: REASONS.pad, mtime: minutesAgo(300) }
    ];
    files = {};
    sample.forEach(function (file) {
      files[file.path] = file.level;
    });

    var history = [
      { kind: "day", time: minutesAgo(5) },
      { kind: "system", time: minutesAgo(5), text: "File sincronizzato con il peer: " + sample[0].path },
      { kind: "system", time: minutesAgo(5), text: "Aggiunto 1 file: users.json" },
      { kind: "mine", level: 1, time: minutesAgo(4), text: "Ciao! Mi hai mandato il codice per il lavoro? L'hai ricevuto?" },
      { kind: "peer", level: 2, time: minutesAgo(4), text: "Sì, è arrivato. Ma questo canale è sicuro?" },
      { kind: "mine", level: 1, time: minutesAgo(3), text: "Sì, è cifrato con chiavi quantistiche." },
      { kind: "peer", level: 1, time: minutesAgo(3), text: "Quantistiche? Non ci capisco niente, ma mi fido." },
      { kind: "peer", level: 3, time: minutesAgo(2), file: makeReceivedFile("relazione.pdf", 1258291) }
    ];

    window.setTimeout(connect, 0); // dopo la risposta, così app.js è pronto ad ascoltare
    return Promise.resolve({ files: sample, history: history, pad: { remaining: pad, total: PAD_TOTAL } });
  }

  // --- Chat ---

  function sendMessage(text, level) {
    return transfer("message", utf8Length(text), level).then(function () {
      peerReply(level);
    });
  }

  function sendChatFile(file, level) {
    return transfer("file", file.size, level);
  }

  function saveReceivedFile(id) {
    var item = received[id];
    if (!item) {
      return Promise.reject({ code: "invalid", text: "File non trovato." });
    }
    // Un collegamento temporaneo al contenuto, cliccato via codice: il browser scarica il file
    var link = document.createElement("a");
    link.href = URL.createObjectURL(item.blob);
    link.download = item.name;
    link.click();
    window.setTimeout(function () {
      URL.revokeObjectURL(link.href);
    }, 1000);
    return Promise.resolve();
  }

  // --- Cartella ---

  // Un cambio di livello o un'eliminazione è un piccolo messaggio, non il file intero:
  // viaggia al nuovo livello o al livello del file eliminato (paper, sezione 3.3).
  var CONTROL_BYTES = 150;

  function sendFile(path, size, level) {
    return transfer("file", size, level).then(function () {
      files[path] = level;
    });
  }

  function setFileLevel(path, level) {
    return transfer("message", CONTROL_BYTES, level).then(function () {
      files[path] = level;
    });
  }

  function deleteFile(path, level) {
    return transfer("message", CONTROL_BYTES, level).then(function () {
      delete files[path];
    });
  }

  function changeFolder() {
    return wait(300);
  }

  function openFolder() {
    return Promise.reject({ code: "unavailable", text: "Nella demo non c'è una cartella vera da aprire." });
  }

  // --- Barra "Demo" e menu degli eventi da simulare ---
  // Serve a provare oggi gli stati che il backend vero produrrà.

  var demoBar = document.createElement("div");
  demoBar.className = "demo-bar";
  demoBar.setAttribute("role", "note");

  var demoText = document.createElement("p");
  var demoLabel = document.createElement("strong");
  demoLabel.textContent = "Demo";
  demoText.append(demoLabel, document.createTextNode(" · nessun backend collegato: dati, tempi e risposte sono simulati."));

  var menu = document.createElement("details");
  menu.className = "demo-bar__menu";
  menu.hidden = true; // compare quando l'app è avviata
  var summary = document.createElement("summary");
  summary.textContent = "Simula un evento";
  var list = document.createElement("div");
  list.className = "demo-bar__list";
  menu.append(summary, list);
  demoBar.append(demoText, menu);
  document.body.prepend(demoBar);

  // Ogni voce: un testo (anche una funzione, per usare il nome del peer) e cosa fa
  var ACTIONS = [
    {
      label: function () { return peerName() + " ti invia un file"; },
      run: function () {
        receive("file", 1258291, 3, function () {
          emit("message", { level: 3, claimedLevel: 3, file: makeReceivedFile("verbale_riunione.pdf", 1258291) });
        });
      }
    },
    {
      label: function () { return "Arriva un messaggio da un mittente non atteso"; },
      run: function () {
        if (connected) {
          emit("rejected", { from: "mallory" });
        }
      }
    },
    {
      label: function () { return "Il livello dichiarato è diverso da quello attestato"; },
      run: function () {
        var text = "Ti giro i dati del progetto.";
        receive("message", utf8Length(text), 2, function () {
          emit("message", { level: 2, claimedLevel: 1, text: text });
        });
      }
    },
    {
      label: function () { return peerName() + " alza il livello di un file"; },
      run: function () {
        var path = Object.keys(files).find(function (p) {
          return files[p] > 1;
        });
        if (connected && path) {
          files[path] -= 1; // alzare = verso L1, cioè verso il numero più basso
          emit("file-level", { path: path, level: files[path] });
        }
      }
    },
    {
      label: function () { return peerName() + " aggiunge un file alla cartella"; },
      run: function () {
        var path = "preventivo_" + nextFileId++ + ".pdf";
        window.setTimeout(function () {
          if (connected) {
            files[path] = 2;
            emit("file-added", { path: path, size: 345678, level: 2, mtime: new Date() });
          }
        }, 1100);
      }
    },
    {
      label: function () { return "Il prossimo invio fallisce: ticket scaduto"; },
      run: function () { forced = "ticket"; }
    },
    {
      label: function () { return "Il prossimo invio a L2 fallisce: limite L2 esaurito"; },
      run: function () { forced = "l2-limit"; }
    },
    {
      label: function () { return connected ? "La connessione cade" : "Riconnetti"; },
      run: function () {
        if (connected) {
          connected = false;
          transfers.slice().forEach(function (item) {
            item.reject(failure("connection"));
          });
          transfers = [];
          emit("connection", { state: "lost" });
        } else {
          connect();
        }
      }
    }
  ];

  // Ricostruisce i pulsanti a ogni apertura: alcuni testi cambiano (nome del peer, connessione)
  function fillMenu() {
    list.textContent = "";
    ACTIONS.forEach(function (action) {
      var button = document.createElement("button");
      button.type = "button";
      button.textContent = action.label();
      button.addEventListener("click", function () {
        menu.open = false;
        action.run();
      });
      list.appendChild(button);
    });
  }

  menu.addEventListener("toggle", function () {
    if (menu.open) {
      fillMenu();
    }
  });

  function showDemoMenu() {
    menu.hidden = false;
  }

  window.QkdBackend = {
    isSimulation: true,
    on: on,
    loadEnrollment: loadEnrollment,
    enrollFromMiddleware: enrollFromMiddleware,
    enrollFromBlob: enrollFromBlob,
    start: start,
    estimate: estimate,
    sendMessage: sendMessage,
    sendChatFile: sendChatFile,
    saveReceivedFile: saveReceivedFile,
    sendFile: sendFile,
    setFileLevel: setFileLevel,
    deleteFile: deleteFile,
    changeFolder: changeFolder,
    openFolder: openFolder
  };
})();
