import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { StandardMerkleTree } from '@openzeppelin/merkle-tree';
import { FetchRequest, Wallet, verifyTypedData } from 'ethers';
import jsSha3 from 'js-sha3';
import sharp from 'sharp';
import {
  DEMO_CANDIDATE_PHOTOS_DIR,
  DEMO_CATEGORIAS,
  DEMO_LISTAS,
  VALIDATION_EIP712_TYPES,
  VOTE_EIP712_TYPES,
  VOTO_BLANCO,
  VOTO_NULO,
  buildBallotDomain,
  buildDefaultWindow,
  buildLocalMerkleTreeFromHashes,
  buildRpcConnection,
  buildSelectionPayloadAndCandidateIds,
  buildSignedVoteBundle,
  calcularNullifier,
  computeExcludedLeafHashesFromDnis,
  computeSelectionHash,
  parseAuthMethodInput,
  parseDateTimeInput,
  pickBallotChoice,
  renderCandidateAvatarPng,
  renderListLogoPng,
  resolveDefaultBatchSize,
  selectHalfLeaves,
} from './demo-comicio.mjs';

const { keccak256 } = jsSha3;

describe('demo-comicio helpers', () => {
  it('buildDefaultWindow calcula apertura +1h y cierre +2d', () => {
    const now = new Date('2026-12-06T14:00:00.000Z');
    const { fechaInicio, fechaFin } = buildDefaultWindow(now);
    assert.equal(fechaInicio.getTime() - now.getTime(), 60 * 60 * 1000);
    assert.equal(fechaFin.getTime() - now.getTime(), 2 * 24 * 60 * 60 * 1000);
  });

  it('parseDateTimeInput soporta vacío (fallback), ISO y formato local', () => {
    const fallback = new Date('2026-12-06T15:00:00.000Z');
    assert.equal(
      parseDateTimeInput('', fallback).toISOString(),
      fallback.toISOString(),
    );
    assert.equal(
      parseDateTimeInput('2026-12-08T18:30:00.000Z', fallback).toISOString(),
      '2026-12-08T18:30:00.000Z',
    );

    const local1 = parseDateTimeInput('2026-12-08 18:30', fallback);
    assert.equal(local1.getFullYear(), 2026);
    assert.equal(local1.getMonth(), 11);
    assert.equal(local1.getDate(), 8);
    assert.equal(local1.getHours(), 18);
    assert.equal(local1.getMinutes(), 30);

    const local2 = parseDateTimeInput('08/12/2026 09:15', fallback);
    assert.equal(local2.getFullYear(), 2026);
    assert.equal(local2.getMonth(), 11);
    assert.equal(local2.getDate(), 8);
    assert.equal(local2.getHours(), 9);
    assert.equal(local2.getMinutes(), 15);

    assert.throws(() => parseDateTimeInput('31/02/2026 10:00', fallback));
    assert.throws(() => parseDateTimeInput('fecha-invalida', fallback));
  });

  it('parseAuthMethodInput mapea SSO, GOOGLE y ambos', () => {
    assert.deepEqual(parseAuthMethodInput(''), ['SSO_INSTITUCIONAL']);
    assert.deepEqual(parseAuthMethodInput('1'), ['SSO_INSTITUCIONAL']);
    assert.deepEqual(parseAuthMethodInput('sso'), ['SSO_INSTITUCIONAL']);
    assert.deepEqual(parseAuthMethodInput('2'), ['GOOGLE']);
    assert.deepEqual(parseAuthMethodInput('Google'), ['GOOGLE']);
    assert.deepEqual(parseAuthMethodInput('3'), [
      'SSO_INSTITUCIONAL',
      'GOOGLE',
    ]);
    assert.deepEqual(parseAuthMethodInput('ambos'), [
      'SSO_INSTITUCIONAL',
      'GOOGLE',
    ]);
    assert.throws(() => parseAuthMethodInput('facebook'));
  });

  it('datos precargados tienen listas con candidatos en todas las categorías y fotos válidas', () => {
    const roles = new Set(DEMO_CATEGORIAS.map((c) => c.nombre));
    const usedPhotos = new Set();
    assert.equal(DEMO_CATEGORIAS.length, 4);
    assert.equal(DEMO_LISTAS.length, 4);
    for (const lista of DEMO_LISTAS) {
      assert.ok(lista.nombre && lista.sigla && lista.color);
      assert.equal(lista.candidatos.length, 4);
      const listPhotos = new Set();
      for (const cand of lista.candidatos) {
        assert.ok(cand.nombre && cand.apellido);
        assert.ok(roles.has(cand.rol));
        assert.ok(cand.foto);
        assert.equal(existsSync(resolve(DEMO_CANDIDATE_PHOTOS_DIR, cand.foto)), true);
        assert.equal(listPhotos.has(cand.foto), false);
        listPhotos.add(cand.foto);
        usedPhotos.add(cand.foto);
      }
    }
    assert.equal(usedPhotos.size, 7);
  });

  it('renderListLogoPng y renderCandidateAvatarPng producen PNG reales compatibles con ElectoralImageService', async () => {
    const lista = DEMO_LISTAS[0];
    const logo = await renderListLogoPng(lista);
    const avatar = await renderCandidateAvatarPng(lista, lista.candidatos[0]);

    const pngMagic = [0x89, 0x50, 0x4e, 0x47];
    for (let i = 0; i < pngMagic.length; i++) {
      assert.equal(logo[i], pngMagic[i]);
      assert.equal(avatar[i], pngMagic[i]);
    }
    assert.ok(logo.length < 2 * 1024 * 1024);
    assert.ok(avatar.length < 2 * 1024 * 1024);

    const logoMeta = await sharp(logo).metadata();
    const avatarMeta = await sharp(avatar).metadata();
    assert.equal(logoMeta.format, 'png');
    assert.equal(logoMeta.width, 800);
    assert.equal(logoMeta.height, 400);
    assert.equal(avatarMeta.format, 'png');
    assert.equal(avatarMeta.width, 400);
    assert.equal(avatarMeta.height, 400);
  });

  it('buildLocalMerkleTreeFromHashes reconstruye StandardMerkleTree idéntico al backend', () => {
    const dnis = ['40111222', '41222333', '42333444', '43444555', '44555666'];
    const hashes = dnis.map((dni) => keccak256(dni));

    const local = buildLocalMerkleTreeFromHashes(hashes);
    const sorted = [...hashes].sort((a, b) => a.localeCompare(b));
    const expectedTree = StandardMerkleTree.of(
      sorted.map((h) => [`0x${h}`]),
      ['bytes32'],
    );
    assert.equal(local.root, expectedTree.root);

    for (const leaf of local.sortedLeaves) {
      const proof = local.getProofForIndex(leaf.indiceHoja);
      assert.equal(
        StandardMerkleTree.verify(
          local.root,
          ['bytes32'],
          [leaf.voterLeaf],
          proof,
        ),
        true,
      );
    }
  });

  it('selectHalfLeaves particiona exactamente en mitad sin duplicados ni solapamiento', () => {
    const hashes = Array.from({ length: 11 }, (_, i) => keccak256(String(40000000 + i)));
    const { sortedLeaves } = buildLocalMerkleTreeFromHashes(hashes);
    const { selected, remaining } = selectHalfLeaves(sortedLeaves);

    assert.equal(selected.length, 5);
    assert.equal(remaining.length, 6);

    const selectedSet = new Set(selected.map((x) => x.hashHoja));
    const remainingSet = new Set(remaining.map((x) => x.hashHoja));
    assert.equal(selectedSet.size, 5);
    assert.equal(remainingSet.size, 6);
    for (const h of selectedSet) {
      assert.equal(remainingSet.has(h), false);
    }
  });

  it('selectHalfLeaves excluye las hojas correspondientes a los DNIs protegidos', () => {
    const dnis = ['40111222', '41222333', '42333444', '43444555'];
    const hashes = dnis.map((dni) => keccak256(dni));
    const { sortedLeaves } = buildLocalMerkleTreeFromHashes(hashes);
    const excluded = computeExcludedLeafHashesFromDnis([
      '40.111.222',
      '42333444',
    ]);
    const { selected, remaining, protectedLeaves } = selectHalfLeaves(
      sortedLeaves,
      2,
      excluded,
    );

    assert.equal(protectedLeaves.length, 2);
    assert.equal(selected.length, 2);
    assert.equal(remaining.length, 2);

    const selectedSet = new Set(selected.map((x) => x.hashHoja));
    for (const leaf of protectedLeaves) {
      assert.equal(selectedSet.has(leaf.hashHoja), false);
    }
    assert.throws(() => computeExcludedLeafHashesFromDnis(['abc']));
  });

  it('buildSelectionPayloadAndCandidateIds, nullifier y firmas EIP-712 Vote/Validation son válidos', async () => {
    const listaMock = {
      idLista: 10,
      candidatos: [
        { idCategoria: 2, idCandidato: 12 },
        { idCategoria: 1, idCandidato: 11 },
      ],
    };

    const listaSel = buildSelectionPayloadAndCandidateIds({
      tipo: 'LISTA',
      lista: listaMock,
    });
    assert.deepEqual(listaSel.candidateIds, [11n, 12n]);
    assert.equal(listaSel.payload.votoEnBlanco, false);

    const blankSel = buildSelectionPayloadAndCandidateIds({ tipo: 'BLANCO' });
    assert.deepEqual(blankSel.candidateIds, [VOTO_BLANCO]);

    const nullSel = buildSelectionPayloadAndCandidateIds({ tipo: 'NULO' });
    assert.deepEqual(nullSel.candidateIds, [VOTO_NULO]);

    const validatorWallet = Wallet.createRandom();
    const ballotAddress = '0x1111111111111111111111111111111111111111';
    const voterLeaf = `0x${keccak256('40111222')}`;
    const bundle = await buildSignedVoteBundle({
      idEleccion: 7,
      chainId: 31337,
      ballotAddress,
      voterLeaf,
      merkleProof: [],
      selection: listaSel.payload,
      candidateIds: listaSel.candidateIds,
      validatorWallet,
      timestamp: 1700000000,
    });

    const expectedNullifier = calcularNullifier('0x02' + 'a'.repeat(64), 7);
    assert.match(expectedNullifier, /^0x[0-9a-f]{64}$/);
    assert.equal(
      bundle.voteInput.selectionHash,
      computeSelectionHash(listaSel.payload),
    );

    const domain = buildBallotDomain(31337, ballotAddress);
    const recoveredVoter = verifyTypedData(
      domain,
      VOTE_EIP712_TYPES,
      {
        electionId: bundle.voteInput.electionId,
        nullifier: bundle.voteInput.nullifier,
        selectionHash: bundle.voteInput.selectionHash,
        candidateIds: bundle.voteInput.candidateIds,
        timestamp: bundle.voteInput.timestamp,
      },
      bundle.signature,
    );
    assert.equal(
      recoveredVoter.toLowerCase(),
      bundle.expectedSigner.toLowerCase(),
    );

    const recoveredValidator = verifyTypedData(
      domain,
      VALIDATION_EIP712_TYPES,
      {
        electionId: bundle.voteInput.electionId,
        nullifier: bundle.voteInput.nullifier,
        selectionHash: bundle.voteInput.selectionHash,
        candidateIds: bundle.voteInput.candidateIds,
        timestamp: bundle.voteInput.timestamp,
        expectedSigner: bundle.voteInput.expectedSigner,
      },
      bundle.validatorSignature,
    );
    assert.equal(
      recoveredValidator.toLowerCase(),
      validatorWallet.address.toLowerCase(),
    );
  });

  it('pickBallotChoice respeta permitirVotoNulo=false', () => {
    const listas = DEMO_LISTAS.map((l, idx) => ({ ...l, idLista: idx + 1 }));
    const blankChoice = pickBallotChoice(listas, false, () => 0.01);
    assert.equal(blankChoice.tipo, 'BLANCO');

    const noNullChoice = pickBallotChoice(listas, false, () => 0.05);
    assert.equal(noNullChoice.tipo, 'LISTA');

    const nullChoice = pickBallotChoice(listas, true, () => 0.05);
    assert.equal(nullChoice.tipo, 'NULO');
  });

  it('buildRpcConnection adjunta headers de Cloudflare Access y valida par completo', () => {
    assert.equal(
      buildRpcConnection('https://rpc-admin11.probit.com.ar'),
      'https://rpc-admin11.probit.com.ar',
    );

    const req = buildRpcConnection('https://rpc-admin11.probit.com.ar', {
      cfAccessClientId: 'id-123',
      cfAccessClientSecret: 'secret-456',
    });
    assert.ok(req instanceof FetchRequest);
    assert.equal(req.url, 'https://rpc-admin11.probit.com.ar');
    assert.equal(req.getHeader('cf-access-client-id'), 'id-123');
    assert.equal(req.getHeader('cf-access-client-secret'), 'secret-456');

    assert.throws(() =>
      buildRpcConnection('https://rpc-admin11.probit.com.ar', {
        cfAccessClientId: 'solo-id',
      }),
    );
    assert.throws(() =>
      buildRpcConnection('https://rpc-admin11.probit.com.ar', {
        cfAccessClientSecret: 'solo-secret',
      }),
    );
  });

  it('resolveDefaultBatchSize usa 25 en loopback Hardhat y 10 en RPC remoto o testnet', () => {
    assert.equal(resolveDefaultBatchSize('http://127.0.0.1:8545', 31337), 25);
    assert.equal(resolveDefaultBatchSize('http://localhost:8545', 31337), 25);
    assert.equal(
      resolveDefaultBatchSize('https://rpc-admin11.probit.com.ar', 31337),
      10,
    );
    assert.equal(
      resolveDefaultBatchSize('https://rpc-admin11.probit.com.ar', 11155111),
      10,
    );
  });
});
