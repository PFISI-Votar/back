#!/usr/bin/env node
/**
 * Crea un comicio demo completo en la rama demo:
 * - Solicita por consola nombre, descripción, método de auth (SSO / GOOGLE / Ambos),
 *   apertura (default: ahora + 1h), cierre (default: ahora + 2d) y mensaje en login.
 * - Crea categorías/roles, listas, candidatos e imágenes PNG reales (sharp).
 * - Importa el padrón CSV por DNI, genera el árbol Merkle, oficializa y despliega on-chain.
 * - Publica la raíz Merkle, abre el comicio y emite votos on-chain válidos (EIP-712 +
 *   firma institucional + Merkle proof) para la mitad del padrón, sin Autogestión.
 * - Verifica los resultados on-chain y vía API pública.
 */
import { config } from 'dotenv';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { Contract, JsonRpcProvider, Wallet } from 'ethers';
import {
  DEFAULT_DESCRIPCION_COMICIO,
  DEFAULT_NOMBRE_COMICIO,
  DEFAULT_PADRON_PATH,
  DEMO_CATEGORIAS,
  DEMO_LISTAS,
  OBSERVACION_LOGIN_DEFAULT,
  VOTO_BLANCO,
  VOTO_NULO,
  buildDefaultWindow,
  buildLocalMerkleTreeFromHashes,
  buildRpcConnection,
  buildSelectionPayloadAndCandidateIds,
  buildSignedVoteBundle,
  computeExcludedLeafHashesFromDnis,
  formatLocalDateTime,
  parseAuthMethodInput,
  parseDateTimeInput,
  pickBallotChoice,
  renderCandidateAvatarPng,
  renderListLogoPng,
  resolveDefaultBatchSize,
  selectHalfLeaves,
} from './lib/demo-comicio.mjs';

const backRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
config({ path: resolve(backRoot, '.env') });
const blockchainEnvPath = resolve(backRoot, '.env.blockchain.local');
if (process.env.LOAD_BLOCKCHAIN_LOCAL === 'true' && existsSync(blockchainEnvPath)) {
  config({ path: blockchainEnvPath, override: true });
}

const BALLOT_DEMO_ABI = [
  'function VALIDATOR_ROLE() view returns (bytes32)',
  'function hasRole(bytes32 role, address account) view returns (bool)',
  'function hasVoted(uint256 electionId, bytes32 voterLeaf) view returns (bool)',
  'function castSignedVote((uint256 electionId, bytes32 voterLeaf, bytes32 nullifier, bytes32 selectionHash, uint256[] candidateIds, uint256 timestamp, address expectedSigner) vote, bytes32[] merkleProof, bytes signature, bytes validatorSignature)',
  'event SignedVoteCast(uint256 indexed electionId, bytes32 indexed nullifier, bytes32 selectionHash, address signer)',
];

const VOTE_REGISTRY_DEMO_ABI = [
  'function getParticipationStats(uint256 electionId) view returns (uint256 totalVotes, uint256 blankVotes, uint256 nullVotes)',
  'function getTally(uint256 electionId, uint256 candidateId) view returns (uint256)',
  'function verifyReceipt(bytes32 receiptHash) view returns (bool)',
];

const DEFAULT_API_URL = 'https://demo.votar.net.ar';

const log = (step, detail = '') => {
  console.log(`\n[demo] ${step}${detail ? `: ${detail}` : ''}`);
};

const sublog = (detail) => {
  console.log(`[demo]   ${detail}`);
};

const fail = (message) => {
  console.error(`\n[demo] ERROR: ${message}`);
  process.exit(1);
};

const sleep = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

function printHelp() {
  console.log(`
Uso:
  node scripts/crear-comicio-demo.mjs [opciones]
  npm run demo:comicio -- [opciones]

Opciones:
  --help, -h             Muestra esta ayuda y sale.
  --api-url <url>          URL base del backend (default: ${DEFAULT_API_URL}).
  --rpc-url <url>          URL del nodo RPC (default: SEPOLIA_RPC_URL o http://127.0.0.1:8545).
  --cf-client-id <id>      CF-Access-Client-Id (default: CF_ACCESS_CLIENT_ID).
  --cf-client-secret <s>   CF-Access-Client-Secret (default: CF_ACCESS_CLIENT_SECRET).
  --padron <ruta>          Ruta al CSV del padrón (obligatorio salvo DEMO_PADRON_CSV).
  --exclude-dnis <lista>   DNIs separados por coma a excluir de la votación automática.
  --tipo <tipo>            POR_LISTA (default) o POR_CANDIDATO.
  --votes <n>              Cantidad de votos a emitir (default: mitad del padrón).
  --batch-size <n>         Tamaño de lote on-chain (default: 25 local, 10 remoto/testnet).
  --skip-index           No indexar muestra en /votos/transaccion-publica.
  --non-interactive      Usa defaults o flags sin pedir datos por consola.
  --nombre <texto>       Nombre del comicio (para --non-interactive).
  --descripcion <texto>  Descripción del comicio.
  --auth <valor>         sso | google | ambos | 1 | 2 | 3.
  --inicio <fecha>       Fecha apertura (DD/MM/AAAA HH:mm, AAAA-MM-DD HH:mm o ISO).
  --fin <fecha>          Fecha cierre (DD/MM/AAAA HH:mm, AAAA-MM-DD HH:mm o ISO).
  --mensaje <texto>      Mensaje de login en BUD ("-" para ocultar).
  --nick <usuario>       Nick de administrador UTN (en interactivo sugiere DEV_ADMIN_NICK; obligatorio con --non-interactive).
  --password <clave>     Contraseña de administrador UTN (en interactivo siempre se solicita salvo --password; --non-interactive usa DEV_ADMIN_PASSWORD).
`);
}

function parseArgs(argv) {
  const opts = {
    help: false,
    apiUrl: (process.env.API_BASE_URL?.trim() || DEFAULT_API_URL).replace(/\/$/, ''),
    rpcUrl: process.env.SEPOLIA_RPC_URL?.trim() || undefined,
    cfClientId: process.env.CF_ACCESS_CLIENT_ID?.trim() || undefined,
    cfClientSecret: process.env.CF_ACCESS_CLIENT_SECRET?.trim() || undefined,
    padron: process.env.DEMO_PADRON_CSV?.trim() || DEFAULT_PADRON_PATH,
    excludeDnis: [],
    tipo: 'POR_LISTA',
    votes: undefined,
    batchSize: undefined,
    skipIndex: false,
    nonInteractive: false,
    nombre: undefined,
    descripcion: undefined,
    auth: undefined,
    inicio: undefined,
    fin: undefined,
    mensaje: undefined,
    nick: undefined,
    nickFromCli: false,
    password: undefined,
    envNick: process.env.DEV_ADMIN_NICK?.trim() || undefined,
    envPassword: process.env.DEV_ADMIN_PASSWORD?.trim() || undefined,
  };

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) {
        fail(`Falta valor para la opción ${arg}`);
      }
      i += 1;
      return argv[i];
    };

    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--non-interactive') {
      opts.nonInteractive = true;
    } else if (arg === '--skip-index') {
      opts.skipIndex = true;
    } else if (arg === '--api-url') {
      opts.apiUrl = next().replace(/\/$/, '');
    } else if (arg === '--rpc-url') {
      opts.rpcUrl = next().trim();
    } else if (arg === '--cf-client-id') {
      opts.cfClientId = next().trim();
    } else if (arg === '--cf-client-secret') {
      opts.cfClientSecret = next().trim();
    } else if (arg === '--padron') {
      opts.padron = next();
    } else if (arg === '--exclude-dnis') {
      opts.excludeDnis.push(
        ...next()
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean),
      );
    } else if (arg === '--tipo') {
      opts.tipo = next().toUpperCase();
    } else if (arg === '--votes') {
      opts.votes = Number(next());
      if (!Number.isInteger(opts.votes) || opts.votes < 1) {
        fail('--votes debe ser un entero positivo.');
      }
    } else if (arg === '--batch-size') {
      opts.batchSize = Number(next());
      if (!Number.isInteger(opts.batchSize) || opts.batchSize < 1) {
        fail('--batch-size debe ser un entero positivo.');
      }
    } else if (arg === '--nombre') {
      opts.nombre = next();
    } else if (arg === '--descripcion') {
      opts.descripcion = next();
    } else if (arg === '--auth') {
      opts.auth = next();
    } else if (arg === '--inicio') {
      opts.inicio = next();
    } else if (arg === '--fin') {
      opts.fin = next();
    } else if (arg === '--mensaje') {
      opts.mensaje = next();
    } else if (arg === '--nick') {
      opts.nick = next().trim();
      opts.nickFromCli = true;
    } else if (arg === '--password') {
      opts.password = next();
    } else {
      fail(`Opción desconocida: ${arg}. Usá --help para ver opciones.`);
    }
  }

  if (opts.tipo !== 'POR_LISTA' && opts.tipo !== 'POR_CANDIDATO') {
    fail('--tipo debe ser POR_LISTA o POR_CANDIDATO.');
  }

  return opts;
}

const getCookieHeader = (response) => {
  const raw = response.headers.getSetCookie?.() ?? [];
  if (raw.length > 0) {
    return raw.map((cookie) => cookie.split(';')[0]).join('; ');
  }
  const single = response.headers.get('set-cookie');
  return single
    ? single
        .split(',')
        .map((c) => c.split(';')[0].trim())
        .join('; ')
    : '';
};

async function api(baseUrl, path, options = {}, cookies = '') {
  const headers = { ...(options.headers ?? {}) };
  if (cookies) {
    headers.Cookie = cookies;
  }
  const response = await fetch(`${baseUrl}${path}`, { ...options, headers });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { response, body, status: response.status, ok: response.ok };
}

async function promptWithDefault(rl, label, defaultValue) {
  const hint = defaultValue !== '' ? ` [${defaultValue}]` : '';
  const answer = (await rl.question(`${label}${hint}: `)).trim();
  return answer === '' ? defaultValue : answer;
}

async function promptSecret(promptText) {
  if (!process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return (await rl.question(promptText)).trim();
    } finally {
      rl.close();
    }
  }

  return new Promise((resolvePromise) => {
    process.stdout.write(promptText);
    const stdin = process.stdin;
    const wasRaw = Boolean(stdin.isRaw);
    stdin.resume();
    stdin.setRawMode(true);
    let value = '';

    const onData = (chunk) => {
      const text = chunk.toString('utf8');
      for (const ch of text) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') {
          stdin.setRawMode(wasRaw);
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          resolvePromise(value.trim());
          return;
        }
        if (ch === '\u0003') {
          stdin.setRawMode(wasRaw);
          stdin.pause();
          stdin.removeListener('data', onData);
          process.stdout.write('\n');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
          }
        } else {
          value += ch;
        }
      }
    };

    stdin.on('data', onData);
  });
}

async function collectConfiguration(opts) {
  const { fechaInicio: defaultInicio, fechaFin: defaultFin } =
    buildDefaultWindow(new Date());

  if (opts.nonInteractive) {
    const nombre = (opts.nombre ?? DEFAULT_NOMBRE_COMICIO).trim();
    const descripcion = (opts.descripcion ?? DEFAULT_DESCRIPCION_COMICIO).trim();
    const metodosAutenticacion = parseAuthMethodInput(opts.auth ?? '1');
    const fechaInicio = parseDateTimeInput(opts.inicio ?? '', defaultInicio);
    const fechaFin = parseDateTimeInput(opts.fin ?? '', defaultFin);
    if (fechaInicio <= new Date()) {
      fail('La fecha de apertura debe ser posterior al momento actual.');
    }
    if (fechaFin <= fechaInicio) {
      fail('La fecha de cierre debe ser posterior a la fecha de apertura.');
    }
    const rawMensaje = opts.mensaje ?? OBSERVACION_LOGIN_DEFAULT;
    const observacionLogin =
      rawMensaje === '-' || rawMensaje.toLowerCase() === 'ninguno'
        ? ''
        : rawMensaje;

    if (!opts.padron || !existsSync(opts.padron)) {
      fail(
        opts.padron
          ? `No se encontró el archivo de padrón: ${opts.padron}`
          : 'En modo --non-interactive pasá --padron <ruta> o configurá DEMO_PADRON_CSV.',
      );
    }
    const nick = opts.nick || opts.envNick;
    const password = opts.password || opts.envPassword;
    if (!nick || !password) {
      fail(
        'En modo --non-interactive configurá DEV_ADMIN_NICK y DEV_ADMIN_PASSWORD en .env o pasá --nick y --password.',
      );
    }

    return {
      nombre,
      descripcion,
      metodosAutenticacion,
      fechaInicio,
      fechaFin,
      observacionLogin,
      padronPath: opts.padron,
      nick,
      password,
    };
  }

  console.log('============================================================');
  console.log('  VOTAR — Generador de Comicio Demo');
  console.log('============================================================');
  console.log('Presioná Enter para aceptar los valores sugeridos entre [].\n');

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let nombre;
  let descripcion;
  let metodosAutenticacion;
  let fechaInicio;
  let fechaFin;
  let observacionLogin;
  let padronPath = opts.padron;
  let nick = opts.nick;

  try {
    nombre = await promptWithDefault(
      rl,
      '1) Nombre del comicio',
      opts.nombre ?? DEFAULT_NOMBRE_COMICIO,
    );
    descripcion = await promptWithDefault(
      rl,
      '2) Descripción',
      opts.descripcion ?? DEFAULT_DESCRIPCION_COMICIO,
    );

    while (!metodosAutenticacion) {
      const rawAuth = await promptWithDefault(
        rl,
        '3) Método de autenticación — [1] SSO Institucional | [2] Google | [3] Ambos',
        opts.auth ?? '1',
      );
      try {
        metodosAutenticacion = parseAuthMethodInput(rawAuth);
      } catch (error) {
        console.log(`   ⚠ ${error.message}`);
      }
    }

    while (!fechaInicio) {
      const hint = `${formatLocalDateTime(defaultInicio)} (${defaultInicio.toISOString()})`;
      const rawInicio = (
        await rl.question(`4) Fecha y hora de apertura [${hint}]: `)
      ).trim();
      try {
        const candidate = parseDateTimeInput(
          rawInicio || opts.inicio || '',
          defaultInicio,
        );
        if (candidate <= new Date()) {
          console.log('   ⚠ La apertura debe ser posterior al momento actual.');
          continue;
        }
        fechaInicio = candidate;
      } catch (error) {
        console.log(`   ⚠ ${error.message}`);
      }
    }

    while (!fechaFin) {
      const hint = `${formatLocalDateTime(defaultFin)} (${defaultFin.toISOString()})`;
      const rawFin = (
        await rl.question(`5) Fecha y hora de cierre [${hint}]: `)
      ).trim();
      try {
        const candidate = parseDateTimeInput(
          rawFin || opts.fin || '',
          defaultFin,
        );
        if (candidate <= fechaInicio) {
          console.log('   ⚠ El cierre debe ser posterior a la apertura.');
          continue;
        }
        fechaFin = candidate;
      } catch (error) {
        console.log(`   ⚠ ${error.message}`);
      }
    }

    const msgHint = `${OBSERVACION_LOGIN_DEFAULT.slice(0, 60)}...`;
    const rawMensaje = (
      await rl.question(
        `6) Mensaje en el login [Enter = texto institucional, "-" = ocultar] (${msgHint}): `,
      )
    ).trim();
    if (rawMensaje === '-' || rawMensaje.toLowerCase() === 'ninguno') {
      observacionLogin = '';
    } else if (rawMensaje === '') {
      observacionLogin = opts.mensaje ?? OBSERVACION_LOGIN_DEFAULT;
    } else {
      observacionLogin = rawMensaje;
    }

    while (!padronPath || !existsSync(padronPath)) {
      if (padronPath) {
        console.log(`   ⚠ No se encontró el padrón en: ${padronPath}`);
      }
      padronPath = (
        await rl.question('Ruta al archivo CSV del padrón: ')
      ).trim();
    }

    if (!opts.nickFromCli) {
      while (!nick) {
        nick = (
          await promptWithDefault(
            rl,
            '7) Usuario admin (Autogestión UTN)',
            opts.envNick ?? '',
          )
        ).trim();
      }
    }
  } finally {
    rl.close();
  }

  let password = opts.password;
  while (!password) {
    password = await promptSecret(`8) Contraseña para ${nick}: `);
  }

  return {
    nombre,
    descripcion,
    metodosAutenticacion,
    fechaInicio,
    fechaFin,
    observacionLogin,
    padronPath,
    nick,
    password,
  };
}

async function promptTotpCode() {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    let code = '';
    while (!code) {
      code = (await rl.question('Código 2FA (TOTP de 6 dígitos): '))
        .replace(/\s+/g, '')
        .trim();
    }
    return code;
  } finally {
    rl.close();
  }
}

async function sendCastWithRetry(
  ballotContract,
  bundle,
  txParams,
  maxAttempts = 3,
) {
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await ballotContract.castSignedVote(
        bundle.voteInput,
        bundle.merkleProof,
        bundle.signature,
        bundle.validatorSignature,
        txParams,
      );
    } catch (error) {
      lastError = error;
      const msg = error instanceof Error ? error.message : String(error);
      const isPermanent =
        /InvalidMerkleProof|AlreadyVoted|InvalidSignature|InvalidValidatorSignature|ElectionClosed|InvalidCandidateId|RevoteDisabled/i.test(
          msg,
        );
      if (isPermanent || attempt === maxAttempts) {
        throw error;
      }
      await sleep(attempt * 1000);
    }
  }
  throw lastError;
}

function selectSampleIndices(total, sampleCount) {
  if (total <= sampleCount) {
    return Array.from({ length: total }, (_, idx) => idx);
  }
  const indices = new Set([0, total - 1]);
  const step = Math.max(1, Math.floor((total - 1) / (sampleCount - 1)));
  for (let idx = step; idx < total - 1 && indices.size < sampleCount; idx += step) {
    indices.add(idx);
  }
  return [...indices].sort((a, b) => a - b);
}

const main = async () => {
  const opts = parseArgs(process.argv);
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  const cfg = await collectConfiguration(opts);
  const baseUrl = opts.apiUrl;

  log('1/12 Login administrador', `${cfg.nick} -> ${baseUrl}`);
  let loginRes;
  let currentPassword = cfg.password;
  for (let attempt = 1; attempt <= 3; attempt++) {
    loginRes = await api(baseUrl, '/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nick: cfg.nick, password: currentPassword }),
    });
    if (loginRes.ok) {
      break;
    }
    if (loginRes.status === 401 && !opts.nonInteractive && attempt < 3) {
      console.log(`   ⚠ Credenciales inválidas (intento ${attempt}/3).`);
      currentPassword = '';
      while (!currentPassword) {
        currentPassword = await promptSecret(`Contraseña para ${cfg.nick}: `);
      }
      continue;
    }
    fail(`Login admin ${loginRes.status} — ${JSON.stringify(loginRes.body)}`);
  }
  if (loginRes.body?.twoFactor?.challengeToken) {
    if (opts.nonInteractive) {
      fail('La cuenta admin requiere 2FA TOTP; ejecutá sin --non-interactive.');
    }
    const { challengeToken, status, secret, otpauthUrl } =
      loginRes.body.twoFactor;
    if (status === 'setup_required' && secret) {
      sublog('2FA pendiente de vinculación (setup_required).');
      sublog(`Secreto Base32: ${secret}`);
      if (otpauthUrl) {
        sublog(`URL otpauth: ${otpauthUrl}`);
      }
    }
    for (let attempt = 1; attempt <= 3; attempt++) {
      const code = await promptTotpCode();
      loginRes = await api(baseUrl, '/auth/2fa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeToken,
          code,
        }),
      });
      if (loginRes.ok) {
        break;
      }
      if (loginRes.status === 401 && attempt < 3) {
        console.log(`   ⚠ Código 2FA inválido (intento ${attempt}/3).`);
        continue;
      }
      fail(
        `Verificación 2FA ${loginRes.status} — ${JSON.stringify(loginRes.body)}`,
      );
    }
  }
  const cookies = getCookieHeader(loginRes.response);
  if (!cookies) {
    fail('El login no devolvió cookies de sesión.');
  }
  sublog(`Sesión iniciada: ${loginRes.body?.user?.name ?? cfg.nick}`);

  log('2/12 Crear comicio', cfg.nombre);
  const createRes = await api(
    baseUrl,
    '/elecciones',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nombre: cfg.nombre,
        descripcion: cfg.descripcion,
        observacionLogin: cfg.observacionLogin,
        fechaInicio: cfg.fechaInicio.toISOString(),
        fechaFin: cfg.fechaFin.toISOString(),
        tipoVotacion: opts.tipo,
        metodosAutenticacion: cfg.metodosAutenticacion,
      }),
    },
    cookies,
  );
  if (!createRes.ok) {
    fail(
      `Crear comicio ${createRes.status} — ${JSON.stringify(createRes.body)}`,
    );
  }
  const idEleccion = createRes.body.idEleccion;
  sublog(
    `idEleccion=${idEleccion} | tipo=${opts.tipo} | auth=${cfg.metodosAutenticacion.join(',')}`,
  );

  log('3/12 Crear roles / categorías', `${DEMO_CATEGORIAS.length} cargos`);
  const categoriaByRol = new Map();
  for (const catSpec of DEMO_CATEGORIAS) {
    const catRes = await api(
      baseUrl,
      `/elecciones/${idEleccion}/categorias`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(catSpec),
      },
      cookies,
    );
    if (!catRes.ok) {
      fail(
        `Crear categoría "${catSpec.nombre}" ${catRes.status} — ${JSON.stringify(catRes.body)}`,
      );
    }
    categoriaByRol.set(catSpec.nombre, catRes.body.idCategoria);
    sublog(`✓ ${catSpec.nombre} (idCategoria=${catRes.body.idCategoria})`);
  }

  log(
    '4/12 Cargar listas, candidatos e imágenes PNG',
    `${DEMO_LISTAS.length} listas`,
  );
  const listasCreadas = [];
  const allCandidatos = [];

  for (const listaSpec of DEMO_LISTAS) {
    const listaRes = await api(
      baseUrl,
      `/elecciones/${idEleccion}/listas`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nombre: listaSpec.nombre,
          sigla: listaSpec.sigla,
          color: listaSpec.color,
        }),
      },
      cookies,
    );
    if (!listaRes.ok) {
      fail(
        `Crear lista "${listaSpec.nombre}" ${listaRes.status} — ${JSON.stringify(listaRes.body)}`,
      );
    }
    const idLista = listaRes.body.idLista;

    const logoPng = await renderListLogoPng(listaSpec);
    const logoForm = new FormData();
    logoForm.append(
      'logo',
      new Blob([logoPng], { type: 'image/png' }),
      `logo-${listaSpec.sigla.toLowerCase()}.png`,
    );
    const logoRes = await api(
      baseUrl,
      `/listas/${idLista}/logo`,
      { method: 'PATCH', body: logoForm },
      cookies,
    );
    if (!logoRes.ok) {
      fail(
        `Subir logo lista ${listaSpec.sigla} ${logoRes.status} — ${JSON.stringify(logoRes.body)}`,
      );
    }

    const candidatosLista = [];
    for (let idx = 0; idx < listaSpec.candidatos.length; idx++) {
      const candSpec = listaSpec.candidatos[idx];
      const idCategoria = categoriaByRol.get(candSpec.rol);
      if (!idCategoria) {
        fail(`Rol "${candSpec.rol}" sin categoría creada.`);
      }
      const candRes = await api(
        baseUrl,
        `/listas/${idLista}/candidatos`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nombre: candSpec.nombre,
            apellido: candSpec.apellido,
            idCategoria,
            orden: idx + 1,
            datosAdicionales: {},
          }),
        },
        cookies,
      );
      if (!candRes.ok) {
        fail(
          `Crear candidato "${candSpec.nombre} ${candSpec.apellido}" ${candRes.status} — ${JSON.stringify(candRes.body)}`,
        );
      }
      const idCandidato = candRes.body.idCandidato;

      const avatarPng = await renderCandidateAvatarPng(listaSpec, candSpec);
      const fotoForm = new FormData();
      fotoForm.append(
        'foto',
        new Blob([avatarPng], { type: 'image/png' }),
        `candidato-${idCandidato}.png`,
      );
      const fotoRes = await api(
        baseUrl,
        `/candidatos/${idCandidato}/foto`,
        { method: 'PATCH', body: fotoForm },
        cookies,
      );
      if (!fotoRes.ok) {
        fail(
          `Subir foto candidato ${idCandidato} ${fotoRes.status} — ${JSON.stringify(fotoRes.body)}`,
        );
      }

      const candInfo = {
        idCandidato,
        idCategoria,
        idLista,
        nombre: candSpec.nombre,
        apellido: candSpec.apellido,
        rol: candSpec.rol,
        siglaLista: listaSpec.sigla,
      };
      candidatosLista.push(candInfo);
      allCandidatos.push(candInfo);
    }

    listasCreadas.push({
      idLista,
      nombre: listaSpec.nombre,
      sigla: listaSpec.sigla,
      color: listaSpec.color,
      peso: listaSpec.peso,
      candidatos: candidatosLista,
    });
    sublog(
      `✓ ${listaSpec.sigla} (${listaSpec.nombre}): logo + ${candidatosLista.length} candidatos con foto`,
    );
  }

  log('5/12 Importar padrón POR DNI y generar árbol Merkle', cfg.padronPath);
  const csvBuffer = readFileSync(cfg.padronPath);
  const padronForm = new FormData();
  padronForm.append(
    'file',
    new Blob([csvBuffer], { type: 'text/csv' }),
    basename(cfg.padronPath),
  );
  padronForm.append('criterioHash', 'DNI');
  const importRes = await api(
    baseUrl,
    `/elecciones/${idEleccion}/padron/import?criterioHash=DNI`,
    { method: 'POST', body: padronForm },
    cookies,
  );
  if (!importRes.ok) {
    fail(
      `Importar padrón ${importRes.status} — ${JSON.stringify(importRes.body)}`,
    );
  }
  const merkleRes = await api(
    baseUrl,
    `/elecciones/${idEleccion}/padron/merkle`,
    {},
    cookies,
  );
  if (!merkleRes.ok || merkleRes.body?.estado !== 'GENERADO') {
    fail(
      `Árbol Merkle inválido (${merkleRes.status}) — ${JSON.stringify(merkleRes.body)}`,
    );
  }
  const merkleRoot = merkleRes.body.merkleRoot;
  const totalHojas = merkleRes.body.totalHojas;
  sublog(
    `✓ procesados=${importRes.body.totalProcesados ?? totalHojas} | novedades=${importRes.body.totalNovedades ?? 0} | root=${merkleRoot}`,
  );

  log('6/12 Oficializar comicio y verificar stack on-chain');
  const oficializarRes = await api(
    baseUrl,
    `/elecciones/${idEleccion}/oficializar`,
    { method: 'POST' },
    cookies,
  );
  if (!oficializarRes.ok) {
    fail(
      `Oficializar ${oficializarRes.status} — ${JSON.stringify(oficializarRes.body)}`,
    );
  }
  if (oficializarRes.body?.onChainDesplegado === false) {
    sublog('Despliegue on-chain diferido; reintentando...');
    const retryRes = await api(
      baseUrl,
      `/elecciones/${idEleccion}/reintentar-despliegue-on-chain`,
      { method: 'POST' },
      cookies,
    );
    if (!retryRes.ok) {
      fail(
        `Reintento despliegue on-chain ${retryRes.status} — ${JSON.stringify(retryRes.body)}`,
      );
    }
  }
  sublog(`✓ estado=${oficializarRes.body.estado}`);

  log('7/12 Publicar raíz Merkle on-chain');
  const publishRes = await api(
    baseUrl,
    `/elecciones/${idEleccion}/padron/merkle/publicar`,
    { method: 'POST' },
    cookies,
  );
  if (!publishRes.ok) {
    fail(
      `Publicar raíz Merkle ${publishRes.status} — ${JSON.stringify(publishRes.body)}`,
    );
  }
  sublog(
    `✓ tx=${publishRes.body.txHash} | bloque=${publishRes.body.numeroBloque}`,
  );

  log('8/12 Abrir / iniciar comicio');
  const abrirRes = await api(
    baseUrl,
    `/elecciones/${idEleccion}/abrir`,
    { method: 'POST' },
    cookies,
  );
  if (!abrirRes.ok) {
    fail(`Abrir comicio ${abrirRes.status} — ${JSON.stringify(abrirRes.body)}`);
  }
  sublog(`✓ estado=${abrirRes.body.estado}`);

  log(
    '9/12 Descargar hojas del padrón y reconstruir Merkle Tree local',
    `${totalHojas} hojas esperadas`,
  );
  const hashesHoja = [];
  let page = 1;
  const pageLimit = 200;
  while (true) {
    const votantesRes = await api(
      baseUrl,
      `/elecciones/${idEleccion}/padron/votantes?page=${page}&limit=${pageLimit}`,
      {},
      cookies,
    );
    if (!votantesRes.ok) {
      fail(
        `Listar votantes pág ${page} (${votantesRes.status}) — ${JSON.stringify(votantesRes.body)}`,
      );
    }
    const items = votantesRes.body?.items ?? [];
    for (const item of items) {
      hashesHoja.push(item.hashHoja);
    }
    const totalReportado = Number(votantesRes.body?.total ?? hashesHoja.length);
    if (items.length === 0 || hashesHoja.length >= totalReportado) {
      break;
    }
    page += 1;
  }

  const localTree = buildLocalMerkleTreeFromHashes(hashesHoja);
  if (localTree.root.toLowerCase() !== merkleRoot.toLowerCase()) {
    fail(
      `La raíz Merkle local (${localTree.root}) no coincide con la del backend (${merkleRoot}).`,
    );
  }

  const excludedLeafHashes = computeExcludedLeafHashesFromDnis(opts.excludeDnis);
  const {
    selected: selectedVoters,
    remaining: remainingVoters,
    protectedLeaves,
  } = selectHalfLeaves(localTree.sortedLeaves, opts.votes, excludedLeafHashes);
  sublog(
    `✓ ${localTree.sortedLeaves.length} hojas verificadas | emitirá=${selectedVoters.length} votos | libres para demo manual=${remainingVoters.length} | excepciones=${protectedLeaves.length}`,
  );

  log('10/12 Resolver contratos on-chain y validar wallets/gas');
  const contratoEstadoRes = await api(
    baseUrl,
    `/elecciones/${idEleccion}/contrato-estado-publica`,
  );
  if (!contratoEstadoRes.ok) {
    fail(
      `contrato-estado-publica ${contratoEstadoRes.status} — ${JSON.stringify(contratoEstadoRes.body)}`,
    );
  }
  const contratoEstado = contratoEstadoRes.body;
  const ballotAddress = contratoEstado.contratos?.ballot?.direccion;
  const voteRegistryAddress = contratoEstado.contratos?.voteRegistry?.direccion;
  const auditViewAddress = contratoEstado.contratos?.auditView?.direccion;
  const merkleRootStoreAddress =
    contratoEstado.contratos?.merkleRootStore?.direccion;
  const chainId = Number(contratoEstado.chainId);

  if (!ballotAddress || !voteRegistryAddress) {
    fail('No se pudieron resolver las direcciones de Ballot/VoteRegistry.');
  }

  let permitirVotoNulo = true;
  const votoNuloRes = await api(
    baseUrl,
    `/elecciones/${idEleccion}/configuracion-voto-nulo`,
    {},
    cookies,
  );
  if (votoNuloRes.ok && typeof votoNuloRes.body?.permitirVotoNulo === 'boolean') {
    permitirVotoNulo = votoNuloRes.body.permitirVotoNulo;
  }

  const rpcUrl = opts.rpcUrl || 'http://127.0.0.1:8545';
  const relayerKey =
    process.env.RELAYER_PRIVATE_KEY?.trim() || process.env.PRIVATE_KEY?.trim();
  const validatorKey =
    process.env.VALIDATOR_PRIVATE_KEY?.trim() || process.env.PRIVATE_KEY?.trim();

  if (!relayerKey) {
    fail(
      'Falta RELAYER_PRIVATE_KEY o PRIVATE_KEY en .env/.env.blockchain.local para pagar el gas de los votos demo.',
    );
  }
  if (!validatorKey) {
    fail(
      'Falta VALIDATOR_PRIVATE_KEY o PRIVATE_KEY en .env/.env.blockchain.local para firmar la validación institucional.',
    );
  }

  let rpcConnection;
  try {
    rpcConnection = buildRpcConnection(rpcUrl, {
      cfAccessClientId: opts.cfClientId,
      cfAccessClientSecret: opts.cfClientSecret,
    });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  const hasCfAccess = typeof rpcConnection !== 'string';
  const provider = new JsonRpcProvider(rpcConnection);
  const network = await provider.getNetwork();
  if (Number(network.chainId) !== chainId) {
    fail(
      `ChainId del RPC (${network.chainId}) no coincide con el contrato (${chainId}).`,
    );
  }

  const relayerWallet = new Wallet(relayerKey, provider);
  const validatorWallet = new Wallet(validatorKey);
  const ballotContract = new Contract(
    ballotAddress,
    BALLOT_DEMO_ABI,
    relayerWallet,
  );
  const voteRegistryContract = new Contract(
    voteRegistryAddress,
    VOTE_REGISTRY_DEMO_ABI,
    provider,
  );

  const validatorRole = await ballotContract.VALIDATOR_ROLE();
  const isValidator = await ballotContract.hasRole(
    validatorRole,
    validatorWallet.address,
  );
  if (!isValidator) {
    fail(
      `La wallet ${validatorWallet.address} no tiene VALIDATOR_ROLE en BallotContract (${ballotAddress}). Verificá VALIDATOR_PRIVATE_KEY/PRIVATE_KEY.`,
    );
  }

  const sampleChoice = pickBallotChoice(listasCreadas, permitirVotoNulo);
  const sampleSelection = buildSelectionPayloadAndCandidateIds(sampleChoice);
  const sampleProof = localTree.getProofForIndex(selectedVoters[0].indiceHoja);
  const sampleBundle = await buildSignedVoteBundle({
    idEleccion,
    chainId,
    ballotAddress,
    voterLeaf: selectedVoters[0].voterLeaf,
    merkleProof: sampleProof,
    selection: sampleSelection.payload,
    candidateIds: sampleSelection.candidateIds,
    validatorWallet,
  });

  const estimatedGas = await ballotContract.castSignedVote.estimateGas(
    sampleBundle.voteInput,
    sampleBundle.merkleProof,
    sampleBundle.signature,
    sampleBundle.validatorSignature,
  );
  const gasLimit = (estimatedGas * 125n) / 100n;
  const feeData = await provider.getFeeData();
  const gasPrice =
    feeData.maxFeePerGas ?? feeData.gasPrice ?? 1_000_000_000n;
  const requiredWei = gasLimit * gasPrice * BigInt(selectedVoters.length);
  const relayerBalance = await provider.getBalance(relayerWallet.address);
  if (relayerBalance < requiredWei) {
    fail(
      `Saldo insuficiente en relayer ${relayerWallet.address} para ${selectedVoters.length} votos. Balance=${relayerBalance} wei, requerido aprox=${requiredWei} wei.`,
    );
  }

  sublog(
    `✓ Ballot=${ballotAddress} | gasLimit=${gasLimit} | saldo relayer OK (${contratoEstado.red} chainId=${chainId} | RPC=${rpcUrl}${hasCfAccess ? ' + CF Access' : ''})`,
  );

  log(
    '11/12 Emitir votos on-chain para la mitad del padrón',
    `${selectedVoters.length} votos (sin Autogestión)`,
  );

  const expectedByCandidateId = new Map(
    allCandidatos.map((c) => [c.idCandidato, 0]),
  );
  const expectedByListId = new Map(listasCreadas.map((l) => [l.idLista, 0]));
  let expectedBlank = 0;
  let expectedNull = 0;

  const preparedVotes = [];
  for (let i = 0; i < selectedVoters.length; i++) {
    const voter = selectedVoters[i];
    const choice =
      i === 0
        ? sampleChoice
        : pickBallotChoice(listasCreadas, permitirVotoNulo);
    const { payload, candidateIds } =
      i === 0 ? sampleSelection : buildSelectionPayloadAndCandidateIds(choice);

    if (choice.tipo === 'BLANCO') {
      expectedBlank += 1;
    } else if (choice.tipo === 'NULO') {
      expectedNull += 1;
    } else {
      expectedByListId.set(
        choice.lista.idLista,
        (expectedByListId.get(choice.lista.idLista) ?? 0) + 1,
      );
      for (const cand of choice.lista.candidatos) {
        expectedByCandidateId.set(
          cand.idCandidato,
          (expectedByCandidateId.get(cand.idCandidato) ?? 0) + 1,
        );
      }
    }

    const bundle =
      i === 0
        ? sampleBundle
        : await buildSignedVoteBundle({
            idEleccion,
            chainId,
            ballotAddress,
            voterLeaf: voter.voterLeaf,
            merkleProof: localTree.getProofForIndex(voter.indiceHoja),
            selection: payload,
            candidateIds,
            validatorWallet,
          });
    preparedVotes.push({ voter, bundle });
  }

  const batchSize = opts.batchSize ?? resolveDefaultBatchSize(rpcUrl, chainId);
  const totalBatches = Math.ceil(preparedVotes.length / batchSize);
  let nextNonce = await provider.getTransactionCount(
    relayerWallet.address,
    'pending',
  );
  const castRecords = [];

  for (let b = 0; b < totalBatches; b++) {
    const slice = preparedVotes.slice(b * batchSize, (b + 1) * batchSize);
    const sent = [];

    for (const item of slice) {
      let tx;
      try {
        tx = await sendCastWithRetry(ballotContract, item.bundle, {
          nonce: nextNonce,
          gasLimit,
        });
        nextNonce += 1;
      } catch {
        nextNonce = await provider.getTransactionCount(
          relayerWallet.address,
          'pending',
        );
        tx = await sendCastWithRetry(ballotContract, item.bundle, {
          nonce: nextNonce,
          gasLimit,
        });
        nextNonce += 1;
      }
      sent.push({ ...item, tx });
    }

    const receipts = await Promise.all(sent.map((entry) => entry.tx.wait(1)));
    for (let idx = 0; idx < receipts.length; idx++) {
      const receipt = receipts[idx];
      const entry = sent[idx];
      if (!receipt || receipt.status !== 1) {
        fail(
          `Transacción fallida para hoja ${entry.voter.voterLeaf} (tx=${entry.tx.hash})`,
        );
      }
      const hasSignedVoteCast = receipt.logs.some((rawLog) => {
        try {
          const parsed = ballotContract.interface.parseLog({
            topics: [...rawLog.topics],
            data: rawLog.data,
          });
          return (
            parsed?.name === 'SignedVoteCast' &&
            Number(parsed.args[0]) === idEleccion &&
            String(parsed.args[1]).toLowerCase() ===
              entry.bundle.nullifier.toLowerCase()
          );
        } catch {
          return false;
        }
      });
      if (!hasSignedVoteCast) {
        fail(
          `La tx ${receipt.hash} se minó sin evento SignedVoteCast válido.`,
        );
      }
      castRecords.push({
        voterLeaf: entry.voter.voterLeaf,
        nullifier: entry.bundle.nullifier,
        txHash: receipt.hash,
        blockNumber: receipt.blockNumber,
      });
    }

    sublog(
      `lote ${b + 1}/${totalBatches} — ${castRecords.length}/${preparedVotes.length} votos confirmados`,
    );
  }

  const expectedTotal = preparedVotes.length;

  log('12/12 Verificar cómputo on-chain y vía API');
  const [onChainTotal, onChainBlank, onChainNull] =
    await voteRegistryContract.getParticipationStats(idEleccion);

  if (
    Number(onChainTotal) !== expectedTotal ||
    Number(onChainBlank) !== expectedBlank ||
    Number(onChainNull) !== expectedNull
  ) {
    fail(
      `Discrepancia en VoteRegistry.getParticipationStats: ` +
        `onChain=(${onChainTotal}, ${onChainBlank}, ${onChainNull}) vs ` +
        `esperado=(${expectedTotal}, ${expectedBlank}, ${expectedNull})`,
    );
  }
  sublog(
    `✓ VoteRegistry.getParticipationStats: total=${onChainTotal}, blanco=${onChainBlank}, nulo=${onChainNull}`,
  );

  for (const cand of allCandidatos) {
    const onChainTally = Number(
      await voteRegistryContract.getTally(idEleccion, cand.idCandidato),
    );
    const expectedTally = expectedByCandidateId.get(cand.idCandidato) ?? 0;
    if (onChainTally !== expectedTally) {
      fail(
        `Tally on-chain distinto para candidato ${cand.idCandidato} (${cand.nombre} ${cand.apellido}): onChain=${onChainTally}, esperado=${expectedTally}`,
      );
    }
  }
  sublog(
    `✓ VoteRegistry.getTally verificado para los ${allCandidatos.length} candidatos`,
  );

  const sampleIndices = selectSampleIndices(castRecords.length, 10);
  for (const idx of sampleIndices) {
    const rec = castRecords[idx];
    const [leafVoted, receiptIncluded] = await Promise.all([
      ballotContract.hasVoted(idEleccion, rec.voterLeaf),
      voteRegistryContract.verifyReceipt(rec.nullifier),
    ]);
    if (!leafVoted || !receiptIncluded) {
      fail(
        `Verificación por muestra falló en voto #${idx}: hasVoted=${leafVoted}, verifyReceipt=${receiptIncluded}`,
      );
    }
  }
  for (const leaf of protectedLeaves) {
    const unvoted = await ballotContract.hasVoted(idEleccion, leaf.voterLeaf);
    if (unvoted) {
      fail('Una hoja marcada como excepción figura como hasVoted=true.');
    }
  }
  if (remainingVoters.length > 0 && protectedLeaves.length === 0) {
    const unvoted = await ballotContract.hasVoted(
      idEleccion,
      remainingVoters[0].voterLeaf,
    );
    if (unvoted) {
      fail('Una hoja de la mitad no votante figura como hasVoted=true.');
    }
  }
  sublog(
    `✓ Muestra de ${sampleIndices.length} votos verificada (hasVoted + verifyReceipt) y mitad restante sin votar confirmada`,
  );

  const sampleTxHashes = sampleIndices
    .slice(0, 5)
    .map((idx) => castRecords[idx].txHash);

  if (!opts.skipIndex) {
    let indexedCount = 0;
    for (const txHash of sampleTxHashes) {
      const idxRes = await api(
        baseUrl,
        `/elecciones/${idEleccion}/votos/transaccion-publica`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ txHash }),
        },
      );
      if (idxRes.ok) {
        indexedCount += 1;
      } else {
        sublog(
          `⚠ No se pudo indexar tx ${txHash} (${idxRes.status}) — se continúa`,
        );
      }
    }
    sublog(
      `✓ ${indexedCount}/${sampleTxHashes.length} transacciones de muestra indexadas para el dashboard`,
    );
  }

  for (const txHash of sampleTxHashes.slice(0, 3)) {
    const verifyRes = await api(baseUrl, `/recibos/verificar/${txHash}`);
    if (
      !verifyRes.ok ||
      verifyRes.body?.confirmado !== true ||
      Number(verifyRes.body?.idEleccion) !== idEleccion
    ) {
      fail(
        `Verificación de recibo ${txHash} falló (${verifyRes.status}) — ${JSON.stringify(verifyRes.body)}`,
      );
    }
  }
  sublog(
    `✓ ${Math.min(3, sampleTxHashes.length)} recibos verificados vía GET /recibos/verificar/:txHash`,
  );

  let resultadosOk = false;
  let lastResultadosBody = null;
  for (let attempt = 1; attempt <= 6; attempt++) {
    const res = await api(baseUrl, `/elecciones/${idEleccion}/resultados`);
    if (res.ok) {
      lastResultadosBody = res.body;
      const p = res.body?.participacion;
      if (
        Number(p?.totalVotos) === expectedTotal &&
        Number(p?.votosBlanco) === expectedBlank &&
        Number(p?.votosNulo) === expectedNull
      ) {
        resultadosOk = true;
        break;
      }
    }
    if (attempt < 6) {
      await sleep(2000);
    }
  }
  if (!resultadosOk) {
    fail(
      `GET /elecciones/${idEleccion}/resultados no reflejó los tallies esperados (${expectedTotal}/${expectedBlank}/${expectedNull}): ${JSON.stringify(lastResultadosBody?.participacion)}`,
    );
  }
  sublog('✓ GET /elecciones/:id/resultados coincide con blockchain');

  const frontUrl = (process.env.FRONTEND_URL ?? DEFAULT_API_URL).replace(
    /\/$/,
    '',
  );

  console.log('\n============================================================');
  console.log('  COMICIO DEMO CREADO Y VERIFICADO');
  console.log('============================================================');
  console.log(`  idEleccion:        ${idEleccion}`);
  console.log(`  Nombre:            ${cfg.nombre}`);
  console.log(`  Tipo votación:     ${opts.tipo}`);
  console.log(`  Autenticación:     ${cfg.metodosAutenticacion.join(', ')}`);
  console.log(
    `  Apertura:          ${formatLocalDateTime(cfg.fechaInicio)} (${cfg.fechaInicio.toISOString()})`,
  );
  console.log(
    `  Cierre:            ${formatLocalDateTime(cfg.fechaFin)} (${cfg.fechaFin.toISOString()})`,
  );
  console.log(`  Padrón (POR DNI):  ${localTree.sortedLeaves.length} votantes`);
  console.log(
    `  Votos emitidos:    ${expectedTotal} (${((expectedTotal / localTree.sortedLeaves.length) * 100).toFixed(1)}%)`,
  );
  console.log(`  Votantes libres:   ${remainingVoters.length}`);
  console.log(`  Merkle Root:       ${merkleRoot}`);
  console.log(`  BallotContract:    ${ballotAddress}`);
  console.log(`  VoteRegistry:      ${voteRegistryAddress}`);
  console.log(`  AuditView:         ${auditViewAddress ?? '-'}`);
  console.log(`  MerkleRootStore:   ${merkleRootStoreAddress ?? '-'}`);
  console.log('\n  Resultados por lista:');
  for (const lista of listasCreadas) {
    const votosLista = expectedByListId.get(lista.idLista) ?? 0;
    console.log(`    - [${lista.sigla}] ${lista.nombre}: ${votosLista} votos`);
  }
  console.log(`    - Voto en Blanco: ${expectedBlank} votos`);
  console.log(`    - Voto Nulo:      ${expectedNull} votos`);
  console.log('\n  TxHashes de ejemplo (para verificar recibo):');
  for (const txHash of sampleTxHashes.slice(0, 3)) {
    console.log(`    - ${txHash}`);
  }
  console.log('\n  Accesos:');
  console.log(`    BUD:         ${frontUrl}/comicios/${idEleccion}/votar`);
  console.log(`    Dashboard:   ${frontUrl}/comicios/${idEleccion}/dashboard`);
  console.log(`    Verificador: ${frontUrl}/verificar-voto`);
  console.log(`    API:         ${baseUrl}/elecciones/${idEleccion}/resultados`);
  console.log('============================================================\n');
};

main().catch((error) => {
  fail(error instanceof Error ? error.stack || error.message : String(error));
});
