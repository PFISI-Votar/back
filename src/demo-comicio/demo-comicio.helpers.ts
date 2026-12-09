import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import { StandardMerkleTree } from '@openzeppelin/merkle-tree';
import {
  Wallet,
  keccak256 as ethersKeccak256,
  toUtf8Bytes,
  type TypedDataDomain,
  type TypedDataField,
} from 'ethers';
import { keccak256 } from 'js-sha3';
import sharp from 'sharp';
import { CriterioHashPadron } from '@/padron/enums/criterio-hash-padron.enum';
import { hashVotante } from '@/padron/utils/keccak.util';
import { stripBytes32Prefix, toBytes32Hex } from '@/padron/utils/merkle.util';
import { OBSERVACION_LOGIN_DEFAULT } from '@/eleccion/constants/observacion-login.constant';

export function resolveDemoCandidatePhotosDir(): string {
  const candidates = [
    resolve(__dirname, 'assets/demo-candidatos'),
    resolve(__dirname, '../../demo-comicio/assets/demo-candidatos'),
    resolve(process.cwd(), 'dist/demo-comicio/assets/demo-candidatos'),
    resolve(process.cwd(), 'src/demo-comicio/assets/demo-candidatos'),
  ];
  for (const dir of candidates) {
    if (existsSync(dir)) {
      return dir;
    }
  }
  return candidates[0];
}

export const DEMO_CANDIDATE_PHOTOS_DIR = resolveDemoCandidatePhotosDir();

export const DEFAULT_NOMBRE_COMICIO =
  'Elección Demo Centro de Estudiantes 2026';

export const DEFAULT_DESCRIPCION_COMICIO =
  'Comicio de prueba con listas, candidatos y padrón precargados.';

export { OBSERVACION_LOGIN_DEFAULT };

export const MAX_UINT256 = (1n << 256n) - 1n;
export const VOTO_BLANCO = MAX_UINT256 - 1n;
export const VOTO_NULO = MAX_UINT256;

const REGEX_DNI = /^\d{7,9}$/;

export const VOTE_EIP712_TYPES: Record<string, TypedDataField[]> = {
  Vote: [
    { name: 'electionId', type: 'uint256' },
    { name: 'nullifier', type: 'bytes32' },
    { name: 'selectionHash', type: 'bytes32' },
    { name: 'candidateIds', type: 'uint256[]' },
    { name: 'timestamp', type: 'uint256' },
  ],
};

export const VALIDATION_EIP712_TYPES: Record<string, TypedDataField[]> = {
  Validation: [
    { name: 'electionId', type: 'uint256' },
    { name: 'nullifier', type: 'bytes32' },
    { name: 'selectionHash', type: 'bytes32' },
    { name: 'candidateIds', type: 'uint256[]' },
    { name: 'timestamp', type: 'uint256' },
    { name: 'expectedSigner', type: 'address' },
  ],
};

export interface DemoCategoriaSpec {
  nombre: string;
  descripcion: string;
  minimoPostulantes: number;
  maximoPostulantes: number;
  orden: number;
}

export interface DemoCandidatoSpec {
  nombre: string;
  apellido: string;
  rol: string;
  foto?: string;
}

export interface DemoListaSpec {
  nombre: string;
  sigla: string;
  color: string;
  peso: number;
  candidatos: DemoCandidatoSpec[];
}

export interface DemoCandidatoCreado {
  idCandidato: number;
  idCategoria: number;
  idLista: number;
  nombre: string;
  apellido: string;
  rol: string;
  siglaLista: string;
}

export interface DemoListaCreada {
  idLista: number;
  nombre: string;
  sigla: string;
  color: string;
  peso: number;
  candidatos: DemoCandidatoCreado[];
}

export interface SortedLeaf {
  hashHoja: string;
  voterLeaf: string;
  indiceHoja: number;
}

export interface LocalMerkleTree {
  tree: StandardMerkleTree<string[]>;
  root: string;
  sortedLeaves: SortedLeaf[];
  getProofForIndex: (indiceHoja: number) => string[];
}

export interface BallotSelectionPayload {
  votoEnBlanco: boolean;
  votoNulo: boolean;
  selecciones: Array<{ idCategoria: number; idCandidato: number }>;
}

export type BallotChoice =
  | { tipo: 'BLANCO'; lista: null }
  | { tipo: 'NULO'; lista: null }
  | { tipo: 'LISTA'; lista: DemoListaCreada };

export interface SignedVoteBundle {
  voteInput: {
    electionId: bigint;
    voterLeaf: string;
    nullifier: string;
    selectionHash: string;
    candidateIds: bigint[];
    timestamp: bigint;
    expectedSigner: string;
  };
  merkleProof: string[];
  signature: string;
  validatorSignature: string;
  nullifier: string;
  expectedSigner: string;
}

export const DEMO_CATEGORIAS: readonly DemoCategoriaSpec[] = [
  {
    nombre: 'Presidente',
    descripcion: 'Representación institucional y conducción general',
    minimoPostulantes: 1,
    maximoPostulantes: 1,
    orden: 1,
  },
  {
    nombre: 'Vicepresidente',
    descripcion: 'Acompañamiento de gestión y coordinación de secretarías',
    minimoPostulantes: 1,
    maximoPostulantes: 1,
    orden: 2,
  },
  {
    nombre: 'Secretario General',
    descripcion: 'Actas, administración y seguimiento académico',
    minimoPostulantes: 1,
    maximoPostulantes: 1,
    orden: 3,
  },
  {
    nombre: 'Tesorero',
    descripcion: 'Gestión presupuestaria y rendición transparente',
    minimoPostulantes: 1,
    maximoPostulantes: 1,
    orden: 4,
  },
];

export const DEMO_LISTAS: readonly DemoListaSpec[] = [
  {
    nombre: 'Franja Innovación Estudiantil',
    sigla: 'FIE',
    color: '#2563eb',
    peso: 0.34,
    candidatos: [
      {
        nombre: 'Lucía',
        apellido: 'Fernández',
        rol: 'Presidente',
        foto: 'mujer-1.jpg',
      },
      {
        nombre: 'Martín',
        apellido: 'Gómez',
        rol: 'Vicepresidente',
        foto: 'hombre-1.jpg',
      },
      {
        nombre: 'Camila',
        apellido: 'Rodríguez',
        rol: 'Secretario General',
        foto: 'mujer-2.jpg',
      },
      {
        nombre: 'Santiago',
        apellido: 'López',
        rol: 'Tesorero',
        foto: 'hombre-2.jpg',
      },
    ],
  },
  {
    nombre: 'Unidad Tecnológica FRVM',
    sigla: 'UTF',
    color: '#16a34a',
    peso: 0.27,
    candidatos: [
      {
        nombre: 'Valentina',
        apellido: 'Martínez',
        rol: 'Presidente',
        foto: 'mujer-3.jpg',
      },
      {
        nombre: 'Mateo',
        apellido: 'Sánchez',
        rol: 'Vicepresidente',
        foto: 'hombre-3.jpg',
      },
      {
        nombre: 'Sofía',
        apellido: 'Pérez',
        rol: 'Secretario General',
        foto: 'mujer-1.jpg',
      },
      {
        nombre: 'Nicolás',
        apellido: 'Romero',
        rol: 'Tesorero',
        foto: 'hombre-4.jpg',
      },
    ],
  },
  {
    nombre: 'Movimiento Estudiantil Plural',
    sigla: 'MEP',
    color: '#dc2626',
    peso: 0.21,
    candidatos: [
      {
        nombre: 'Agustín',
        apellido: 'Álvarez',
        rol: 'Presidente',
        foto: 'hombre-2.jpg',
      },
      {
        nombre: 'Julieta',
        apellido: 'Torres',
        rol: 'Vicepresidente',
        foto: 'mujer-2.jpg',
      },
      {
        nombre: 'Tomás',
        apellido: 'Ruiz',
        rol: 'Secretario General',
        foto: 'hombre-1.jpg',
      },
      {
        nombre: 'Florencia',
        apellido: 'Díaz',
        rol: 'Tesorero',
        foto: 'mujer-3.jpg',
      },
    ],
  },
  {
    nombre: 'Convergencia Ingeniería Abierta',
    sigla: 'CIA',
    color: '#7c3aed',
    peso: 0.12,
    candidatos: [
      {
        nombre: 'Joaquín',
        apellido: 'Herrera',
        rol: 'Presidente',
        foto: 'hombre-4.jpg',
      },
      {
        nombre: 'Micaela',
        apellido: 'Medina',
        rol: 'Vicepresidente',
        foto: 'mujer-1.jpg',
      },
      {
        nombre: 'Lucas',
        apellido: 'Castro',
        rol: 'Secretario General',
        foto: 'hombre-3.jpg',
      },
      {
        nombre: 'Abril',
        apellido: 'Morales',
        rol: 'Tesorero',
        foto: 'mujer-2.jpg',
      },
    ],
  },
];

const escapeSvgText = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

const getInitials = (nombre: string, apellido: string): string => {
  const first = nombre.trim()[0] ?? '';
  const last = apellido.trim()[0] ?? '';
  return `${first}${last}`.toUpperCase();
};

export async function renderListLogoPng(
  lista: Pick<DemoListaSpec, 'nombre' | 'sigla' | 'color'>,
): Promise<Buffer> {
  const color = lista.color || '#2563eb';
  const svg = `
<svg width="800" height="400" viewBox="0 0 800 400" xmlns="http://www.w3.org/2000/svg">
  <rect width="800" height="400" rx="36" fill="${escapeSvgText(color)}"/>
  <circle cx="115" cy="110" r="85" fill="rgba(255,255,255,0.16)"/>
  <circle cx="695" cy="315" r="120" fill="rgba(255,255,255,0.12)"/>
  <rect x="44" y="44" width="712" height="312" rx="24" fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="3"/>
  <text x="400" y="190" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="108" font-weight="700" fill="#ffffff">${escapeSvgText(lista.sigla)}</text>
  <text x="400" y="268" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="32" font-weight="600" fill="#f8fafc">${escapeSvgText(lista.nombre)}</text>
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export async function renderCandidateAvatarPng(
  lista: Pick<DemoListaSpec, 'color'>,
  candidato: DemoCandidatoSpec,
  photosDir: string = DEMO_CANDIDATE_PHOTOS_DIR,
): Promise<Buffer> {
  if (candidato.foto) {
    const photoPath = resolve(photosDir, candidato.foto);
    if (existsSync(photoPath)) {
      return sharp(photoPath)
        .rotate()
        .resize(400, 400, {
          fit: 'cover',
          position: 'north',
          background: { r: 255, g: 255, b: 255, alpha: 1 },
        })
        .flatten({ background: '#ffffff' })
        .png()
        .toBuffer();
    }
  }

  const color = lista.color || '#2563eb';
  const initials = getInitials(candidato.nombre, candidato.apellido);
  const fullName = `${candidato.nombre} ${candidato.apellido}`.trim();
  const svg = `
<svg width="400" height="400" viewBox="0 0 400 400" xmlns="http://www.w3.org/2000/svg">
  <rect width="400" height="400" fill="${escapeSvgText(color)}"/>
  <circle cx="200" cy="138" r="72" fill="rgba(255,255,255,0.24)"/>
  <rect x="70" y="232" width="260" height="130" rx="64" fill="rgba(255,255,255,0.18)"/>
  <text x="200" y="164" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="68" font-weight="700" fill="#ffffff">${escapeSvgText(initials)}</text>
  <text x="200" y="286" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="22" font-weight="700" fill="#ffffff">${escapeSvgText(fullName)}</text>
  <text x="200" y="324" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="18" font-weight="500" fill="#e2e8f0">${escapeSvgText(candidato.rol)}</text>
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export function buildDefaultWindow(now: Date = new Date()): {
  fechaInicio: Date;
  fechaFin: Date;
} {
  const baseMs = now.getTime();
  return {
    fechaInicio: new Date(baseMs + 60 * 60 * 1000),
    fechaFin: new Date(baseMs + 2 * 24 * 60 * 60 * 1000),
  };
}

/**
 * Normaliza y valida DNIs de excepción (7 a 9 dígitos, igual que Padrón).
 * Nunca expone el valor ingresado en el mensaje de error (Ley 25.326).
 */
export function normalizeExcludedDnis(rawDnis: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of rawDnis) {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) {
      continue;
    }
    const digitsOnly = trimmed.replace(/[\s.-]/g, '');
    if (!REGEX_DNI.test(digitsOnly)) {
      throw new BadRequestException(
        'Formato de DNI inválido en las excepciones. Cada DNI debe tener entre 7 y 9 dígitos.',
      );
    }
    if (!seen.has(digitsOnly)) {
      seen.add(digitsOnly);
      normalized.push(digitsOnly);
    }
  }
  return normalized;
}

export function computeExcludedLeafHashes(
  dnis: readonly string[],
): Set<string> {
  const hashes = new Set<string>();
  for (const dni of dnis) {
    hashes.add(
      hashVotante(dni, undefined, CriterioHashPadron.DNI).toLowerCase(),
    );
  }
  return hashes;
}

export function buildBallotDomain(
  chainId: number,
  ballotAddress: string,
): TypedDataDomain {
  return {
    name: 'VOTAR',
    version: '2',
    chainId: Number(chainId),
    verifyingContract: ballotAddress,
  };
}

export function calcularNullifier(
  publicKeyHex: string,
  idEleccion: number,
): string {
  if (typeof publicKeyHex !== 'string' || publicKeyHex.trim().length === 0) {
    throw new Error('publicKeyHex inválido para calcular nullifier.');
  }
  if (!Number.isInteger(idEleccion) || idEleccion <= 0) {
    throw new Error('idEleccion inválido para calcular nullifier.');
  }
  return `0x${keccak256(`${publicKeyHex}:${idEleccion}`)}`;
}

export function buildSelectionPayloadAndCandidateIds(choice: BallotChoice): {
  payload: BallotSelectionPayload;
  candidateIds: bigint[];
} {
  if (choice.tipo === 'BLANCO') {
    return {
      payload: { votoEnBlanco: true, votoNulo: false, selecciones: [] },
      candidateIds: [VOTO_BLANCO],
    };
  }
  if (choice.tipo === 'NULO') {
    return {
      payload: { votoEnBlanco: false, votoNulo: true, selecciones: [] },
      candidateIds: [VOTO_NULO],
    };
  }
  const { lista } = choice;
  if (!lista || lista.candidatos.length === 0) {
    throw new Error(
      'La lista elegida no tiene candidatos para armar la selección.',
    );
  }

  const selecciones = lista.candidatos
    .map((c) => ({
      idCategoria: Number(c.idCategoria),
      idCandidato: Number(c.idCandidato),
    }))
    .sort(
      (a, b) => a.idCategoria - b.idCategoria || a.idCandidato - b.idCandidato,
    );

  return {
    payload: { votoEnBlanco: false, votoNulo: false, selecciones },
    candidateIds: selecciones.map((s) => BigInt(s.idCandidato)),
  };
}

export function computeSelectionHash(payload: BallotSelectionPayload): string {
  const normalized = {
    votoEnBlanco: payload.votoEnBlanco === true,
    votoNulo: payload.votoNulo === true,
    selecciones: [...payload.selecciones].sort(
      (a, b) => a.idCategoria - b.idCategoria || a.idCandidato - b.idCandidato,
    ),
  };
  return ethersKeccak256(toUtf8Bytes(JSON.stringify(normalized)));
}

export function buildLocalMerkleTreeFromHashes(
  hashesHoja: string[],
): LocalMerkleTree {
  if (hashesHoja.length === 0) {
    throw new Error('No hay hojas para construir el árbol Merkle.');
  }
  const sorted = [...hashesHoja]
    .map((h) => stripBytes32Prefix(h))
    .sort((a, b) => a.localeCompare(b));
  const values = sorted.map((hash) => [toBytes32Hex(hash)]);
  const tree = StandardMerkleTree.of(values, ['bytes32']);
  const sortedLeaves: SortedLeaf[] = sorted.map((hashHoja, indiceHoja) => ({
    hashHoja,
    voterLeaf: toBytes32Hex(hashHoja),
    indiceHoja,
  }));
  return {
    tree,
    root: tree.root,
    sortedLeaves,
    getProofForIndex: (indiceHoja: number) => tree.getProof(indiceHoja),
  };
}

/**
 * Selecciona votantes para emitir votos de prueba excluyendo cualquier hoja
 * correspondiente a los DNIs protegidos para prueba manual.
 */
export function selectLeavesForDemoVoting(
  sortedLeaves: SortedLeaf[],
  excludedLeafHashes: ReadonlySet<string>,
  customCount?: number,
): {
  selected: SortedLeaf[];
  remaining: SortedLeaf[];
  protectedLeaves: SortedLeaf[];
} {
  if (sortedLeaves.length === 0) {
    throw new BadRequestException('El padrón no tiene hojas disponibles.');
  }

  const protectedLeaves: SortedLeaf[] = [];
  const eligibleLeaves: SortedLeaf[] = [];

  for (const leaf of sortedLeaves) {
    if (excludedLeafHashes.has(leaf.hashHoja.toLowerCase())) {
      protectedLeaves.push(leaf);
    } else {
      eligibleLeaves.push(leaf);
    }
  }

  if (eligibleLeaves.length === 0) {
    throw new BadRequestException(
      'Todos los votantes del padrón están excluidos; debe quedar al menos 1 votante habilitado para emitir votos de prueba.',
    );
  }

  const defaultCount = Math.floor(sortedLeaves.length / 2);
  const rawTarget = customCount ?? defaultCount;
  const target = Math.max(
    1,
    Math.min(eligibleLeaves.length, Number(rawTarget)),
  );

  const shuffled = [...eligibleLeaves];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  return {
    selected: shuffled.slice(0, target),
    remaining: [...protectedLeaves, ...shuffled.slice(target)],
    protectedLeaves,
  };
}

export function pickBallotChoice(
  listasConCandidatos: readonly DemoListaCreada[],
  permitirVotoNulo = true,
  rand: () => number = Math.random,
): BallotChoice {
  const r = rand();
  const blankShare = 0.04;
  const nullShare = permitirVotoNulo ? 0.02 : 0;

  if (r < blankShare) {
    return { tipo: 'BLANCO', lista: null };
  }
  if (r < blankShare + nullShare) {
    return { tipo: 'NULO', lista: null };
  }

  const totalListWeight = listasConCandidatos.reduce(
    (acc, l) => acc + (Number(l.peso) > 0 ? Number(l.peso) : 1),
    0,
  );
  const listArea = 1 - blankShare - nullShare;
  const scaled = ((r - blankShare - nullShare) / listArea) * totalListWeight;

  let cursor = 0;
  for (const lista of listasConCandidatos) {
    cursor += Number(lista.peso) > 0 ? Number(lista.peso) : 1;
    if (scaled <= cursor) {
      return { tipo: 'LISTA', lista };
    }
  }
  return { tipo: 'LISTA', lista: listasConCandidatos[0] };
}

export async function buildSignedVoteBundle({
  idEleccion,
  chainId,
  ballotAddress,
  voterLeaf,
  merkleProof,
  selection,
  candidateIds,
  validatorWallet,
  timestamp = Math.floor(Date.now() / 1000),
}: {
  idEleccion: number;
  chainId: number;
  ballotAddress: string;
  voterLeaf: string;
  merkleProof: readonly string[];
  selection: BallotSelectionPayload;
  candidateIds: bigint[];
  validatorWallet: Wallet;
  timestamp?: number;
}): Promise<SignedVoteBundle> {
  const ephemeralWallet = Wallet.createRandom();
  const nullifier = calcularNullifier(
    ephemeralWallet.signingKey.publicKey,
    idEleccion,
  );
  const selectionHash = computeSelectionHash(selection);
  const domain = buildBallotDomain(chainId, ballotAddress);

  const voteMessage = {
    electionId: BigInt(idEleccion),
    nullifier,
    selectionHash,
    candidateIds,
    timestamp: BigInt(timestamp),
  };
  const signature = await ephemeralWallet.signTypedData(
    domain,
    VOTE_EIP712_TYPES,
    voteMessage,
  );

  const validationMessage = {
    ...voteMessage,
    expectedSigner: ephemeralWallet.address,
  };
  const validatorSignature = await validatorWallet.signTypedData(
    domain,
    VALIDATION_EIP712_TYPES,
    validationMessage,
  );

  return {
    voteInput: {
      electionId: BigInt(idEleccion),
      voterLeaf: toBytes32Hex(voterLeaf),
      nullifier,
      selectionHash,
      candidateIds,
      timestamp: BigInt(timestamp),
      expectedSigner: ephemeralWallet.address,
    },
    merkleProof: merkleProof.map((p) => toBytes32Hex(p)),
    signature,
    validatorSignature,
    nullifier,
    expectedSigner: ephemeralWallet.address,
  };
}

export function selectSampleIndices(
  total: number,
  sampleCount: number,
): number[] {
  if (total <= sampleCount) {
    return Array.from({ length: total }, (_, idx) => idx);
  }
  const indices = new Set([0, total - 1]);
  const step = Math.max(1, Math.floor((total - 1) / (sampleCount - 1)));
  for (
    let idx = step;
    idx < total - 1 && indices.size < sampleCount;
    idx += step
  ) {
    indices.add(idx);
  }
  return [...indices].sort((a, b) => a - b);
}

export function resolveDefaultBatchSize(
  rpcUrl: string,
  chainId: number,
): number {
  let isLoopback = false;
  try {
    const { hostname } = new URL(rpcUrl);
    isLoopback =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === '[::1]';
  } catch {
    isLoopback = false;
  }
  return isLoopback && Number(chainId) === 31337 ? 25 : 10;
}
