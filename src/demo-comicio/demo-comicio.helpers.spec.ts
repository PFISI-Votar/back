import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import { StandardMerkleTree } from '@openzeppelin/merkle-tree';
import { Wallet, verifyTypedData } from 'ethers';
import { keccak256 } from 'js-sha3';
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
  buildSelectionPayloadAndCandidateIds,
  buildSignedVoteBundle,
  computeExcludedLeafHashes,
  computeSelectionHash,
  normalizeExcludedDnis,
  pickBallotChoice,
  renderCandidateAvatarPng,
  renderListLogoPng,
  resolveDefaultBatchSize,
  selectLeavesForDemoVoting,
  selectSampleIndices,
  type DemoListaCreada,
} from '@/demo-comicio/demo-comicio.helpers';

describe('demo-comicio helpers', () => {
  it('buildDefaultWindow calcula apertura +1h y cierre +2d', () => {
    const now = new Date('2026-12-06T14:00:00.000Z');
    const { fechaInicio, fechaFin } = buildDefaultWindow(now);
    expect(fechaInicio.getTime() - now.getTime()).toBe(60 * 60 * 1000);
    expect(fechaFin.getTime() - now.getTime()).toBe(2 * 24 * 60 * 60 * 1000);
  });

  it('normalizeExcludedDnis normaliza puntos/espacios, deduplica y rechaza formatos inválidos sin filtrar PII', () => {
    expect(
      normalizeExcludedDnis([' 30.111.222 ', '', '30111222', '31-222-333']),
    ).toEqual(['30111222', '31222333']);

    expect(() => normalizeExcludedDnis(['12345'])).toThrow(BadRequestException);
    expect(() => normalizeExcludedDnis(['abc12345'])).toThrow(
      BadRequestException,
    );
    try {
      normalizeExcludedDnis(['999111222333']);
    } catch (error) {
      expect((error as Error).message).not.toContain('999111222333');
    }
  });

  it('selectLeavesForDemoVoting excluye las hojas correspondientes a los DNIs protegidos', () => {
    const dnis = ['30111222', '30222333', '30333444', '30444555', '30555666'];
    const hashes = dnis.map((d) => keccak256(d));
    const tree = buildLocalMerkleTreeFromHashes(hashes);
    const excluded = computeExcludedLeafHashes(['30111222', '30333444']);

    const { selected, remaining, protectedLeaves } = selectLeavesForDemoVoting(
      tree.sortedLeaves,
      excluded,
      2,
    );

    expect(protectedLeaves).toHaveLength(2);
    expect(selected).toHaveLength(2);
    expect(remaining).toHaveLength(3);

    const selectedSet = new Set(selected.map((x) => x.hashHoja));
    for (const protectedLeaf of protectedLeaves) {
      expect(selectedSet.has(protectedLeaf.hashHoja)).toBe(false);
    }
  });

  it('selectLeavesForDemoVoting lanza BadRequestException si todos los votantes están excluidos', () => {
    const hashes = ['30111222', '30222333'].map((d) => keccak256(d));
    const tree = buildLocalMerkleTreeFromHashes(hashes);
    const excluded = computeExcludedLeafHashes(['30111222', '30222333']);

    expect(() =>
      selectLeavesForDemoVoting(tree.sortedLeaves, excluded),
    ).toThrow(BadRequestException);
  });

  it('datos precargados tienen fotos válidas y renderListLogoPng/renderCandidateAvatarPng generan PNG reales', async () => {
    expect(DEMO_CATEGORIAS).toHaveLength(4);
    expect(DEMO_LISTAS).toHaveLength(4);
    for (const lista of DEMO_LISTAS) {
      for (const cand of lista.candidatos) {
        expect(cand.foto).toBeDefined();
        expect(existsSync(resolve(DEMO_CANDIDATE_PHOTOS_DIR, cand.foto!))).toBe(
          true,
        );
      }
    }

    const logo = await renderListLogoPng(DEMO_LISTAS[0]);
    const avatar = await renderCandidateAvatarPng(
      DEMO_LISTAS[0],
      DEMO_LISTAS[0].candidatos[0],
    );
    expect(logo.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    expect(avatar.subarray(0, 4)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    );
    const logoMeta = await sharp(logo).metadata();
    const avatarMeta = await sharp(avatar).metadata();
    expect(logoMeta.width).toBe(800);
    expect(logoMeta.height).toBe(400);
    expect(avatarMeta.width).toBe(400);
    expect(avatarMeta.height).toBe(400);
  });

  it('buildLocalMerkleTreeFromHashes y firmas EIP-712 son verificables', async () => {
    const hashes = ['30111222', '30222333', '30333444'].map((d) =>
      keccak256(d),
    );
    const local = buildLocalMerkleTreeFromHashes(hashes);
    for (const leaf of local.sortedLeaves) {
      expect(
        StandardMerkleTree.verify(
          local.root,
          ['bytes32'],
          [leaf.voterLeaf],
          local.getProofForIndex(leaf.indiceHoja),
        ),
      ).toBe(true);
    }

    const listaMock: DemoListaCreada = {
      idLista: 1,
      nombre: 'Lista A',
      sigla: 'LA',
      color: '#2563eb',
      peso: 1,
      candidatos: [
        {
          idCandidato: 11,
          idCategoria: 1,
          idLista: 1,
          nombre: 'Ana',
          apellido: 'Pérez',
          rol: 'Presidente',
          siglaLista: 'LA',
        },
      ],
    };
    const listaSel = buildSelectionPayloadAndCandidateIds({
      tipo: 'LISTA',
      lista: listaMock,
    });
    expect(listaSel.candidateIds).toEqual([11n]);
    expect(
      buildSelectionPayloadAndCandidateIds({ tipo: 'BLANCO', lista: null })
        .candidateIds,
    ).toEqual([VOTO_BLANCO]);
    expect(
      buildSelectionPayloadAndCandidateIds({ tipo: 'NULO', lista: null })
        .candidateIds,
    ).toEqual([VOTO_NULO]);

    const validatorWallet = Wallet.createRandom();
    const ballotAddress = '0x1111111111111111111111111111111111111111';
    const bundle = await buildSignedVoteBundle({
      idEleccion: 5,
      chainId: 31337,
      ballotAddress,
      voterLeaf: local.sortedLeaves[0].voterLeaf,
      merkleProof: local.getProofForIndex(0),
      selection: listaSel.payload,
      candidateIds: listaSel.candidateIds,
      validatorWallet,
      timestamp: 1700000000,
    });

    expect(bundle.voteInput.selectionHash).toBe(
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
    expect(recoveredVoter.toLowerCase()).toBe(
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
    expect(recoveredValidator.toLowerCase()).toBe(
      validatorWallet.address.toLowerCase(),
    );
  });

  it('pickBallotChoice, selectSampleIndices y resolveDefaultBatchSize funcionan según configuración', () => {
    const listas: DemoListaCreada[] = [
      {
        idLista: 1,
        nombre: 'A',
        sigla: 'A',
        color: '#000',
        peso: 1,
        candidatos: [],
      },
    ];
    expect(pickBallotChoice(listas, false, () => 0.05).tipo).toBe('LISTA');
    expect(pickBallotChoice(listas, true, () => 0.05).tipo).toBe('NULO');
    expect(selectSampleIndices(3, 10)).toEqual([0, 1, 2]);
    expect(selectSampleIndices(20, 5)).toHaveLength(5);
    expect(resolveDefaultBatchSize('http://127.0.0.1:8545', 31337)).toBe(25);
    expect(resolveDefaultBatchSize('https://rpc.example.com', 11155111)).toBe(
      10,
    );
  });
});
