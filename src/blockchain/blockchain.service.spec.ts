import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import {
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { BlockchainService } from './blockchain.service';
import { ContratoBlockchainService } from './services/contrato-blockchain.service';
import { TransaccionBlockchainService } from './services/transaccion-blockchain.service';
import { RpcProviderFactory } from './rpc/rpc-provider.factory';
import { EleccionEstado } from '@/eleccion/enums/eleccion-estado.enum';
import { JsonRpcProvider, parseEther } from 'ethers';

const mockPublishRoot = jest.fn();
const mockSetElectionState = jest.fn();
const mockSetElectionWindow = jest.fn();
const mockCreateElection = jest.fn();
const mockWait = jest.fn();
const mockGetBlock = jest.fn();
const mockGetTransactionReceipt = jest.fn();
const mockGetBalance = jest.fn();
const mockEstimateGas = jest.fn();
const mockGetFeeData = jest.fn();
const mockParseLog = jest.fn();
const mockGetParticipationStats = jest.fn();
const mockGetRevoteStats = jest.fn();
const mockGetVotesByCandidate = jest.fn();
const mockGetElectionState = jest.fn();
const mockMerkleRootStoreAddress = jest.fn();
const mockGetMerkleRoot = jest.fn();
const mockIsPublished = jest.fn();
const mockRevoteEnabled = jest.fn();
const mockMaxVotesPerVoter = jest.fn();
const mockMinIntervalSeconds = jest.fn();
const mockGetElection = jest.fn();
const mockQueryFilter = jest.fn();
const mockBallotQueryFilter = jest.fn();
const mockRegistryQueryFilter = jest.fn();
const mockMerkleQueryFilter = jest.fn();
const mockVoteCastFilter = jest.fn();
const mockRegisterCandidates = jest.fn();
const mockLockConfigMerkle = jest.fn();
const mockLockConfigFactory = jest.fn();
const mockIsConfigLockedMerkle = jest.fn();
const mockIsConfigLockedFactory = jest.fn();

jest.mock('ethers', () => {
  const actual = jest.requireActual<typeof import('ethers')>('ethers');
  return {
    ...actual,
    Contract: jest.fn().mockImplementation((_address: string, abi: unknown) => {
      const abiList = Array.isArray(abi) ? abi : [];
      const abiHas = (name: string) =>
        abiList.some((item: { name?: string } | string) =>
          typeof item === 'string' ? item.includes(name) : item.name === name,
        );
      const hasRegisterCandidates = abiHas('registerCandidates');
      const hasVoteCast = abiHas('VoteCast');
      const hasSignedVoteCast = abiHas('SignedVoteCast');
      const hasGetParticipation = abiHas('getParticipationStats');
      const hasGetRevoteStats = abiHas('getRevoteStats');
      const hasGetElectionState = abiHas('getElectionState');
      const hasMerkleRootStoreGetter = abiHas('merkleRootStore');
      const hasRevoteEnabled = abiHas('revoteEnabled');
      const hasMaxVotesPerVoter = abiHas('maxVotesPerVoter');
      const hasGetElection = abiHas('getElection');
      const hasMerkleRootStore =
        abiHas('publishRoot') &&
        abiHas('RootPublished') &&
        !hasRegisterCandidates;
      if (hasMerkleRootStore) {
        return {
          publishRoot: mockPublishRoot,
          setElectionState: mockSetElectionState,
          setElectionWindow: mockSetElectionWindow,
          lockConfig: mockLockConfigMerkle,
          isConfigLocked: mockIsConfigLockedMerkle,
          getMerkleRoot: mockGetMerkleRoot,
          isPublished: mockIsPublished,
          filters: {
            RootPublished: jest.fn().mockReturnValue({ type: 'RootPublished' }),
            ElectionStateChanged: jest
              .fn()
              .mockReturnValue({ type: 'ElectionStateChanged' }),
            ElectionWindowSet: jest
              .fn()
              .mockReturnValue({ type: 'ElectionWindowSet' }),
          },
          queryFilter: mockMerkleQueryFilter,
        };
      }
      if (hasSignedVoteCast) {
        return {
          filters: {
            SignedVoteCast: jest
              .fn()
              .mockReturnValue({ type: 'SignedVoteCast' }),
          },
          queryFilter: mockBallotQueryFilter,
        };
      }
      // VOTE_REGISTRY_CONTRACT_ABI carries both the VoteCast/VoteUpdated events
      // and the registerCandidates function fragment in one array (VOTAR-345),
      // so a real Contract built from it supports both — merge, don't branch.
      if (hasRegisterCandidates || hasVoteCast) {
        return {
          registerCandidates: mockRegisterCandidates,
          filters: {
            VoteCast: mockVoteCastFilter,
            VoteUpdated: jest.fn().mockReturnValue({ type: 'VoteUpdated' }),
            CandidateSetRegistered: jest
              .fn()
              .mockReturnValue({ type: 'CandidateSetRegistered' }),
          },
          queryFilter: mockRegistryQueryFilter,
        };
      }
      if (hasGetElectionState && hasMerkleRootStoreGetter) {
        return {
          getElectionState: mockGetElectionState,
          merkleRootStore: mockMerkleRootStoreAddress,
          getParticipationStats: mockGetParticipationStats,
          getRevoteStats: mockGetRevoteStats,
          getVotesByCandidate: mockGetVotesByCandidate,
        };
      }
      if (hasGetParticipation || hasGetRevoteStats) {
        return {
          getParticipationStats: mockGetParticipationStats,
          getRevoteStats: mockGetRevoteStats,
          getVotesByCandidate: mockGetVotesByCandidate,
        };
      }
      if (hasRevoteEnabled) {
        return { revoteEnabled: mockRevoteEnabled };
      }
      if (hasMaxVotesPerVoter) {
        return {
          maxVotesPerVoter: mockMaxVotesPerVoter,
          minIntervalSeconds: mockMinIntervalSeconds,
        };
      }
      if (hasGetElection) {
        return {
          getElection: mockGetElection,
          createElection: mockCreateElection,
          // ELECTION_FACTORY_CONTRACT_ABI (VOTAR-327): also exposes lockConfig,
          // used by BlockchainService.lockRevoteConfig.
          lockConfig: mockLockConfigFactory,
          isConfigLocked: mockIsConfigLockedFactory,
        };
      }
      return {
        publishRoot: mockPublishRoot,
        setElectionState: mockSetElectionState,
        setElectionWindow: mockSetElectionWindow,
        // MERKLE_ROOT_STORE_ABI (VOTAR-327): lockConfig, used by
        // BlockchainService.lockElectionWindow.
        lockConfig: mockLockConfigMerkle,
        isConfigLocked: mockIsConfigLockedMerkle,
      };
    }),
    Wallet: jest.fn().mockImplementation(() => ({
      address: '0x1111111111111111111111111111111111111111',
    })),
    JsonRpcProvider: jest.fn().mockImplementation(() => ({
      getBlock: mockGetBlock,
      getTransactionReceipt: mockGetTransactionReceipt,
      getBalance: mockGetBalance,
      estimateGas: mockEstimateGas,
      getFeeData: mockGetFeeData,
    })),
    Interface: jest.fn().mockImplementation((abi: unknown) => {
      const real = new actual.Interface(abi as never);
      return {
        parseLog: mockParseLog,
        parseError: (data: string) => real.parseError(data),
        encodeFunctionData: (name: string, values?: readonly unknown[]) =>
          real.encodeFunctionData(name, values as never),
      };
    }),
  };
});

describe('BlockchainService', () => {
  let service: BlockchainService;

  const mockConfig = {
    get: jest.fn(),
  };

  const mockContratoBlockchain = {
    getElectionFactory: jest.fn(),
  };

  const mockTransaccionBlockchain = {
    indexarSilencioso: jest.fn(),
    buildRevoteStatsFromIndex: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockConfig.get.mockImplementation((key: string) => {
      const values: Record<string, string> = {
        SEPOLIA_RPC_URL: 'https://sepolia.example.com',
        MERKLE_ROOT_STORE_ADDRESS: '0x55d1d115309872C16B9646362C82fFa246F3F652',
        PRIVATE_KEY: '0x' + '1'.repeat(64),
        BALLOT_CONTRACT_ADDRESS: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
        AUDIT_VIEW_CONTRACT_ADDRESS:
          '0x1111111111111111111111111111111111111111',
        VOTE_REGISTRY_CONTRACT_ADDRESS:
          '0x2222222222222222222222222222222222222222',
        ETHERSCAN_BASE_URL: 'https://sepolia.etherscan.io',
      };
      return values[key];
    });
    mockPublishRoot.mockResolvedValue({ wait: mockWait });
    mockSetElectionState.mockResolvedValue({ wait: mockWait });
    mockSetElectionWindow.mockResolvedValue({ wait: mockWait });
    mockCreateElection.mockResolvedValue({ wait: mockWait });
    mockRegisterCandidates.mockResolvedValue({ wait: mockWait });
    mockSetElectionWindow.mockResolvedValue({ wait: mockWait });
    mockLockConfigMerkle.mockResolvedValue({ wait: mockWait });
    mockLockConfigFactory.mockResolvedValue({ wait: mockWait });
    mockIsConfigLockedMerkle.mockResolvedValue(false);
    mockIsConfigLockedFactory.mockResolvedValue(false);
    mockWait.mockResolvedValue({
      hash: '0xabc',
      blockNumber: 100,
      logs: [{ topics: [], data: '0x' }],
    });
    mockGetBlock.mockResolvedValue({ timestamp: 1700000000 });
    mockParseLog.mockReturnValue({
      name: 'RootPublished',
      args: [42, '0x' + 'a'.repeat(64), 1700000000n],
    });
    mockGetParticipationStats.mockResolvedValue([25n, 0n, 0n]);
    mockGetRevoteStats.mockResolvedValue([30n, 70n, 300000000000000000n]);
    mockGetVotesByCandidate.mockResolvedValue(10n);
    mockGetElectionState.mockResolvedValue(2n);
    mockMerkleRootStoreAddress.mockResolvedValue(
      '0x55d1d115309872C16B9646362C82fFa246F3F652',
    );
    mockGetMerkleRoot.mockResolvedValue(['0x' + 'a'.repeat(64), 1700000000n]);
    mockIsPublished.mockResolvedValue(true);
    mockRevoteEnabled.mockResolvedValue(true);
    mockMaxVotesPerVoter.mockResolvedValue(3n);
    mockMinIntervalSeconds.mockResolvedValue(60n);
    mockVoteCastFilter.mockReturnValue({ type: 'VoteCast' });
    mockQueryFilter.mockResolvedValue([]);
    mockBallotQueryFilter.mockResolvedValue([]);
    mockRegistryQueryFilter.mockResolvedValue([]);
    mockMerkleQueryFilter.mockResolvedValue([]);
    mockGetBalance.mockResolvedValue(parseEther('1'));
    mockEstimateGas.mockResolvedValue(2_000_000n);
    mockGetFeeData.mockResolvedValue({
      maxFeePerGas: 2_000_000_000n,
      gasPrice: 2_000_000_000n,
    });
    mockGetElection.mockResolvedValue({
      ballot: '0x4444444444444444444444444444444444444444',
      voteRegistry: '0x5555555555555555555555555555555555555555',
      auditView: '0x6666666666666666666666666666666666666666',
      exists: true,
    });
    mockContratoBlockchain.getElectionFactory.mockResolvedValue({
      direccionContrato: '0x3333333333333333333333333333333333333333',
    });

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BlockchainService,
        { provide: ConfigService, useValue: mockConfig },
        {
          provide: ContratoBlockchainService,
          useValue: mockContratoBlockchain,
        },
        {
          provide: TransaccionBlockchainService,
          useValue: mockTransaccionBlockchain,
        },
        {
          provide: RpcProviderFactory,
          useValue: {
            getUrls: () => {
              const url: unknown = mockConfig.get('SEPOLIA_RPC_URL');
              return typeof url === 'string' && url ? [url] : [];
            },
            create: () => new JsonRpcProvider('https://sepolia.example.com'),
          },
        },
      ],
    }).compile();

    service = module.get<BlockchainService>(BlockchainService);
  });

  it('publishMerkleRoot returns tx metadata on success (UAT-01)', async () => {
    const merkleRoot = '0x' + 'a'.repeat(64);
    const actual = await service.publishMerkleRoot(42, merkleRoot);

    expect(actual.txHash).toBe('0xabc');
    expect(actual.blockNumber).toBe(100);
    expect(actual.electionId).toBe(42);
    expect(actual.merkleRoot).toBe(merkleRoot);
    expect(mockPublishRoot).toHaveBeenCalledWith(42, merkleRoot);
  });

  it('publishMerkleRoot throws when blockchain env is missing', async () => {
    mockConfig.get.mockImplementation(() => undefined);
    await expect(
      service.publishMerkleRoot(42, '0x' + 'a'.repeat(64)),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('publishMerkleRoot maps AccessControl revert (UAT-02)', async () => {
    mockPublishRoot.mockRejectedValue(
      new Error('AccessControlUnauthorizedAccount'),
    );
    await expect(
      service.publishMerkleRoot(42, '0x' + 'a'.repeat(64)),
    ).rejects.toThrow(/MERKLE_UPDATER_ROLE/);
  });

  it('publishMerkleRoot maps RootLocked revert to a helpful message', async () => {
    mockPublishRoot.mockRejectedValue(
      new Error('execution reverted: RootLocked(42)'),
    );
    await expect(
      service.publishMerkleRoot(42, '0x' + 'a'.repeat(64)),
    ).rejects.toThrow(/sello hermético/);
  });

  it('publishMerkleRoot maps RootIsZero revert to a helpful message', async () => {
    mockPublishRoot.mockRejectedValue(
      new Error('execution reverted: RootIsZero()'),
    );
    await expect(
      service.publishMerkleRoot(42, '0x' + 'a'.repeat(64)),
    ).rejects.toThrow(/raíz Merkle calculada es inválida/);
  });

  it('publishMerkleRoot maps InvalidElectionWindow revert to a helpful message', async () => {
    mockPublishRoot.mockRejectedValue(
      new Error('execution reverted: InvalidElectionWindow()'),
    );
    await expect(
      service.publishMerkleRoot(42, '0x' + 'a'.repeat(64)),
    ).rejects.toThrow(/ventana de votación configurada/);
  });

  it('buildExplorerUrl returns Etherscan link', () => {
    expect(service.buildExplorerUrl('0xabc')).toBe(
      'https://sepolia.etherscan.io/tx/0xabc',
    );
  });

  it('buildExplorerAddressUrl returns Etherscan contract link', () => {
    expect(
      service.buildExplorerAddressUrl(
        '0x5FbDB2315678afecb367f032d93F642f64180aa3',
      ),
    ).toBe(
      'https://sepolia.etherscan.io/address/0x5FbDB2315678afecb367f032d93F642f64180aa3',
    );
  });

  it('getContratoEstadoOnChain returns audit metadata (VOTAR-367)', async () => {
    const actual = await service.getContratoEstadoOnChain(7);

    expect(actual.estadoOnChain).toEqual({ codigo: 2, etiqueta: 'ABIERTA' });
    expect(actual.merkleRoot.publicado).toBe(true);
    expect(actual.merkleRoot.hash).toBe('0x' + 'a'.repeat(64));
    expect(actual.merkleRoot.consistente).toBe(true);
    expect(actual.contratos.auditView.explorerUrl).toContain('/address/');
    expect(actual.revoto.maxVotosPorVotante).toBe(3);
    expect(actual.red).toBe('Sepolia');
  });

  describe('getContratoEstadoOnChain — merkleRoot.consistente (VOTAR-453)', () => {
    it('flags inconsistent state when published with a zero root', async () => {
      mockIsPublished.mockResolvedValue(true);
      mockGetMerkleRoot.mockResolvedValue(['0x' + '0'.repeat(64), 1700000000n]);

      const actual = await service.getContratoEstadoOnChain(7);

      expect(actual.merkleRoot.publicado).toBe(true);
      expect(actual.merkleRoot.hash).toBe('0x' + '0'.repeat(64));
      expect(actual.merkleRoot.consistente).toBe(false);
    });

    it('stays consistent when the root is zero but not published', async () => {
      mockIsPublished.mockResolvedValue(false);
      mockGetMerkleRoot.mockResolvedValue(['0x' + '0'.repeat(64), 0n]);

      const actual = await service.getContratoEstadoOnChain(7);

      expect(actual.merkleRoot.publicado).toBe(false);
      expect(actual.merkleRoot.consistente).toBe(true);
    });
  });

  describe('getContratoEstadoOnChain — revoto.politicaRevoto (VOTAR-453 punto 2)', () => {
    it('reports DISABLED policy when revoteEnabled is false on-chain', async () => {
      mockRevoteEnabled.mockResolvedValue(false);

      const actual = await service.getContratoEstadoOnChain(7);

      expect(actual.revoto.habilitado).toBe(false);
      expect(actual.revoto.politicaRevoto).toBe('DISABLED');
    });
  });

  it('getNetworkDisplayName defaults to Sepolia', () => {
    expect(service.getNetworkDisplayName()).toBe('Sepolia');
  });

  describe('getVoteParticipationByTxHash — VOTAR-360/366', () => {
    const ballot = '0x4444444444444444444444444444444444444444';
    const txHash = '0x' + 'ab'.repeat(32);

    beforeEach(() => {
      mockGetTransactionReceipt.mockResolvedValue({
        hash: txHash,
        status: 1,
        to: ballot,
        blockNumber: 4582193,
        logs: [{ address: ballot, topics: ['0x1'], data: '0x' }],
      });
      mockParseLog.mockReturnValue({
        name: 'SignedVoteCast',
        args: [7n, '0xnull', '0xsel', '0xsigner'],
      });
      mockGetBlock.mockResolvedValue({ timestamp: 1720708200 });
    });

    it('returns participation metadata without vote content fields', async () => {
      const actual = await service.getVoteParticipationByTxHash(txHash);

      expect(actual).toEqual({
        txHash: txHash.toLowerCase(),
        idEleccion: 7,
        blockNumber: 4582193,
        timestamp: new Date(1720708200 * 1000),
        contractAddress: ballot,
      });
      expect(actual).not.toHaveProperty('selectionHash');
      expect(actual).not.toHaveProperty('nullifier');
    });

    it('throws NotFound when receipt is missing (VOTAR-366 UAT-02)', async () => {
      mockGetTransactionReceipt.mockResolvedValue(null);
      await expect(
        service.getVoteParticipationByTxHash(txHash),
      ).rejects.toThrow(/registro de sufragio no pudo ser encontrado/i);
    });

    it('throws when SignedVoteCast is absent (VOTAR-366 UAT-02)', async () => {
      mockParseLog.mockReturnValue(null);
      await expect(
        service.getVoteParticipationByTxHash(txHash),
      ).rejects.toThrow(/registro de sufragio no pudo ser encontrado/i);
    });

    it('VOTAR-439: resolves the vote when the election Ballot differs from the legacy global BALLOT_CONTRACT_ADDRESS', async () => {
      // No env fallback available — forces resolution via ElectionFactory.getElection.
      mockConfig.get.mockImplementation((key: string) => {
        const values: Record<string, string> = {
          SEPOLIA_RPC_URL: 'https://sepolia.example.com',
        };
        return values[key];
      });
      const perElectionBallot = '0x7777777777777777777777777777777777777777';
      mockGetTransactionReceipt.mockResolvedValue({
        hash: txHash,
        status: 1,
        to: perElectionBallot,
        blockNumber: 4582193,
        logs: [{ address: perElectionBallot, topics: ['0x1'], data: '0x' }],
      });
      mockContratoBlockchain.getElectionFactory.mockResolvedValue({
        direccionContrato: '0x3333333333333333333333333333333333333333',
      });
      mockGetElection.mockResolvedValue({
        ballot: perElectionBallot,
        voteRegistry: '0x5555555555555555555555555555555555555555',
        auditView: '0x6666666666666666666666666666666666666666',
        exists: true,
      });

      const actual = await service.getVoteParticipationByTxHash(txHash);

      expect(actual.idEleccion).toBe(7);
      expect(actual.contractAddress).toBe(perElectionBallot);
      expect(mockGetElection).toHaveBeenCalledWith(7);
    });

    it('VOTAR-439: throws NotFound when the tx targets a different election Ballot than the one resolved for the decoded idEleccion', async () => {
      mockConfig.get.mockImplementation((key: string) => {
        const values: Record<string, string> = {
          SEPOLIA_RPC_URL: 'https://sepolia.example.com',
        };
        return values[key];
      });
      mockContratoBlockchain.getElectionFactory.mockResolvedValue({
        direccionContrato: '0x3333333333333333333333333333333333333333',
      });
      mockGetElection.mockResolvedValue({
        ballot: '0x8888888888888888888888888888888888888888',
        voteRegistry: '0x5555555555555555555555555555555555555555',
        auditView: '0x6666666666666666666666666666666666666666',
        exists: true,
      });

      await expect(
        service.getVoteParticipationByTxHash(txHash),
      ).rejects.toThrow(/registro de sufragio no pudo ser encontrado/i);
    });
  });

  describe('syncElectionState — VOTAR-336', () => {
    it('syncs election state to blockchain successfully', async () => {
      const actual = await service.syncElectionState(
        42,
        EleccionEstado.ABIERTA,
      );

      expect(actual.txHash).toBe('0xabc');
      expect(actual.blockNumber).toBe(100);
      expect(mockSetElectionState).toHaveBeenCalledWith(42, 2); // ABIERTA = 2 (OPEN)
    });

    it('maps all election states correctly', async () => {
      await service.syncElectionState(42, EleccionEstado.BORRADOR);
      expect(mockSetElectionState).toHaveBeenCalledWith(42, 0); // DRAFT

      await service.syncElectionState(42, EleccionEstado.CONFIGURADA);
      expect(mockSetElectionState).toHaveBeenCalledWith(42, 1); // CONFIGURED

      await service.syncElectionState(42, EleccionEstado.CERRADA);
      expect(mockSetElectionState).toHaveBeenCalledWith(42, 3); // CLOSED

      await service.syncElectionState(42, EleccionEstado.ESCRUTADA);
      expect(mockSetElectionState).toHaveBeenCalledWith(42, 4); // TALLIED
    });

    it('throws when blockchain env is missing', async () => {
      mockConfig.get.mockImplementation(() => undefined);

      await expect(
        service.syncElectionState(42, EleccionEstado.ABIERTA),
      ).rejects.toThrow(ServiceUnavailableException);
      await expect(
        service.syncElectionState(42, EleccionEstado.ABIERTA),
      ).rejects.toThrow(
        /sincronización de estado on-chain no está configurada/,
      );
    });

    it('maps AccessControl revert to helpful error', async () => {
      mockSetElectionState.mockRejectedValue(
        new Error('AccessControlUnauthorizedAccount'),
      );

      await expect(
        service.syncElectionState(42, EleccionEstado.ABIERTA),
      ).rejects.toThrow(/ELECTION_ADMIN_ROLE/);
    });

    it('maps AccessControl from raw revert .data (real send() shape)', async () => {
      const rawError = Object.assign(
        new Error('execution reverted (unknown custom error)'),
        {
          data: '0xe2517d3f00000000000000000000000011111111111111111111111111111111111111110000000000000000000000000000000000000000000000000000000000000000',
        },
      );
      mockSetElectionState.mockRejectedValue(rawError);

      await expect(
        service.syncElectionState(42, EleccionEstado.ABIERTA),
      ).rejects.toThrow(/ELECTION_ADMIN_ROLE/);
    });

    it('throws when receipt is null', async () => {
      mockWait.mockResolvedValue(null);

      await expect(
        service.syncElectionState(42, EleccionEstado.ABIERTA),
      ).rejects.toThrow(/no devolvió recibo de confirmación/);
    });

    it('handles generic blockchain errors', async () => {
      mockSetElectionState.mockRejectedValue(new Error('Network timeout'));

      await expect(
        service.syncElectionState(42, EleccionEstado.ABIERTA),
      ).rejects.toThrow(/No se pudo sincronizar el estado on-chain/);
    });
  });

  describe('syncElectionWindow — VOTAR-434', () => {
    const start = new Date('2026-08-10T10:00:00.000Z');
    const end = new Date('2026-08-10T18:00:00.000Z');

    it('syncs election window to blockchain successfully', async () => {
      const actual = await service.syncElectionWindow(42, start, end);

      expect(actual.txHash).toBe('0xabc');
      expect(actual.blockNumber).toBe(100);
      expect(mockSetElectionWindow).toHaveBeenCalledWith(
        42,
        Math.floor(start.getTime() / 1000),
        Math.floor(end.getTime() / 1000),
      );
    });

    it('maps AccessControl from raw revert .data (real send() shape)', async () => {
      const rawError = Object.assign(
        new Error('execution reverted (unknown custom error)'),
        {
          data: '0xe2517d3f00000000000000000000000011111111111111111111111111111111111111110000000000000000000000000000000000000000000000000000000000000000',
        },
      );
      mockSetElectionWindow.mockRejectedValue(rawError);

      await expect(service.syncElectionWindow(42, start, end)).rejects.toThrow(
        /ELECTION_ADMIN_ROLE/,
      );
    });

    it('maps InvalidElectionWindow from raw revert .data (real send() shape)', async () => {
      const rawError = Object.assign(
        new Error('execution reverted (unknown custom error)'),
        { data: '0xff6efeb1' },
      );
      mockSetElectionWindow.mockRejectedValue(rawError);

      await expect(service.syncElectionWindow(42, start, end)).rejects.toThrow(
        /ventana de votación configurada/,
      );
    });
  });

  describe('deployElectionStack — VOTAR-434', () => {
    const revoteConfig = {
      enabled: false,
      maxVotesPerVoter: 1,
      minIntervalSeconds: 0,
      policy: 0,
    };

    beforeEach(() => {
      mockGetElection.mockResolvedValue({
        ballot: '0x0000000000000000000000000000000000000000',
        voteRegistry: '0x0000000000000000000000000000000000000000',
        auditView: '0x0000000000000000000000000000000000000000',
        exists: false,
      });
    });

    it('deploys the election stack and returns addresses', async () => {
      mockGetElection
        .mockResolvedValueOnce({
          ballot: '0x0000000000000000000000000000000000000000',
          voteRegistry: '0x0000000000000000000000000000000000000000',
          auditView: '0x0000000000000000000000000000000000000000',
          exists: false,
        })
        .mockResolvedValueOnce({
          ballot: '0x4444444444444444444444444444444444444444',
          voteRegistry: '0x5555555555555555555555555555555555555555',
          auditView: '0x6666666666666666666666666666666666666666',
          exists: true,
        });

      const actual = await service.deployElectionStack(42, revoteConfig);

      expect(actual).toEqual({
        ballot: '0x4444444444444444444444444444444444444444',
        voteRegistry: '0x5555555555555555555555555555555555555555',
        auditView: '0x6666666666666666666666666666666666666666',
        txHash: '0xabc',
        blockNumber: 100,
        alreadyDeployed: false,
      });
      expect(mockCreateElection).toHaveBeenCalledWith(42, revoteConfig);
    });

    it('maps AccessControl from raw revert .data (real send() shape)', async () => {
      const rawError = Object.assign(
        new Error('execution reverted (unknown custom error)'),
        {
          data: '0xe2517d3f00000000000000000000000011111111111111111111111111111111111111110000000000000000000000000000000000000000000000000000000000000000',
        },
      );
      mockCreateElection.mockRejectedValue(rawError);

      await expect(
        service.deployElectionStack(42, revoteConfig),
      ).rejects.toThrow(/DEFAULT_ADMIN_ROLE/);
    });

    it('treats ElectionAlreadyExists from raw revert .data as alreadyDeployed', async () => {
      mockGetElection
        .mockResolvedValueOnce({
          ballot: '0x0000000000000000000000000000000000000000',
          voteRegistry: '0x0000000000000000000000000000000000000000',
          auditView: '0x0000000000000000000000000000000000000000',
          exists: false,
        })
        .mockResolvedValueOnce({
          ballot: '0x4444444444444444444444444444444444444444',
          voteRegistry: '0x5555555555555555555555555555555555555555',
          auditView: '0x6666666666666666666666666666666666666666',
          exists: true,
        });
      const rawError = Object.assign(
        new Error('execution reverted (unknown custom error)'),
        {
          data: '0x2f684674000000000000000000000000000000000000000000000000000000000000002a',
        },
      );
      mockCreateElection.mockRejectedValue(rawError);

      const actual = await service.deployElectionStack(42, revoteConfig);

      expect(actual).toEqual({
        ballot: '0x4444444444444444444444444444444444444444',
        voteRegistry: '0x5555555555555555555555555555555555555555',
        auditView: '0x6666666666666666666666666666666666666666',
        txHash: '',
        blockNumber: 0,
        alreadyDeployed: true,
      });
    });
  });

  describe('assertWalletCanPayCreateElection — VOTAR-482', () => {
    const revoteConfig = {
      enabled: false,
      maxVotesPerVoter: 1,
      minIntervalSeconds: 0,
      policy: 0,
    };

    beforeEach(() => {
      mockGetElection.mockResolvedValue({
        ballot: '0x0000000000000000000000000000000000000000',
        voteRegistry: '0x0000000000000000000000000000000000000000',
        auditView: '0x0000000000000000000000000000000000000000',
        exists: false,
      });
    });

    it('throws 503 when the wallet balance is below the createElection estimate', async () => {
      mockGetBalance.mockResolvedValue(0n);

      await expect(
        service.assertWalletCanPayCreateElection(42, revoteConfig),
      ).rejects.toThrow(ServiceUnavailableException);
    });

    it('passes when the wallet balance covers the createElection estimate', async () => {
      await expect(
        service.assertWalletCanPayCreateElection(42, revoteConfig),
      ).resolves.toBeUndefined();
    });

    it('throws 503 when balance is above 0.005 ETH but below the estimate', async () => {
      mockEstimateGas.mockResolvedValue(10_000_000n);
      mockGetFeeData.mockResolvedValue({
        maxFeePerGas: 3_000_000_000n,
        gasPrice: 3_000_000_000n,
      });
      mockGetBalance.mockResolvedValue(parseEther('0.01'));

      await expect(
        service.assertWalletCanPayCreateElection(42, revoteConfig),
      ).rejects.toThrow(/mínimo estimado/);
    });

    it('throws 503 when getBalance fails so oficializar cannot proceed', async () => {
      mockGetBalance.mockRejectedValue(new Error('RPC timeout'));

      await expect(
        service.assertWalletCanPayCreateElection(42, revoteConfig),
      ).rejects.toThrow(/No se pudo verificar el balance/);
    });

    it('skips the funds check when on-chain is not configured', async () => {
      mockConfig.get.mockImplementation((key: string) => {
        if (key === 'PRIVATE_KEY') {
          return undefined;
        }
        const values: Record<string, string> = {
          SEPOLIA_RPC_URL: 'https://sepolia.example.com',
          MERKLE_ROOT_STORE_ADDRESS:
            '0x55d1d115309872C16B9646362C82fFa246F3F652',
        };
        return values[key];
      });

      await expect(
        service.assertWalletCanPayCreateElection(42, revoteConfig),
      ).resolves.toBeUndefined();
      expect(mockGetBalance).not.toHaveBeenCalled();
    });

    it('skips the funds check when ElectionFactory is not registered', async () => {
      mockContratoBlockchain.getElectionFactory.mockRejectedValue(
        new NotFoundException('ElectionFactory no registrada'),
      );

      await expect(
        service.assertWalletCanPayCreateElection(42, revoteConfig),
      ).resolves.toBeUndefined();
      expect(mockGetBalance).not.toHaveBeenCalled();
    });

    it('skips the funds check when the stack is already deployed', async () => {
      mockGetElection.mockResolvedValue({
        ballot: '0x4444444444444444444444444444444444444444',
        voteRegistry: '0x5555555555555555555555555555555555555555',
        auditView: '0x6666666666666666666666666666666666666666',
        exists: true,
      });
      mockGetBalance.mockRejectedValue(new Error('should not be called'));

      await expect(
        service.assertWalletCanPayCreateElection(42, revoteConfig),
      ).resolves.toBeUndefined();
      expect(mockGetBalance).not.toHaveBeenCalled();
    });

    it('leaves the comicio undeployed when balance cannot cover createElection', async () => {
      mockEstimateGas.mockResolvedValue(10_000_000n);
      mockGetFeeData.mockResolvedValue({
        maxFeePerGas: 3_000_000_000n,
        gasPrice: 3_000_000_000n,
      });
      mockGetBalance.mockResolvedValue(parseEther('0.01'));

      await expect(
        service.deployElectionStack(42, revoteConfig),
      ).rejects.toThrow(ServiceUnavailableException);
      expect(mockCreateElection).not.toHaveBeenCalled();
    });
  });

  describe('registerCandidates — VOTAR-345', () => {
    it('seals the candidate set and returns tx metadata on success', async () => {
      const actual = await service.registerCandidates(42, [101, 202]);

      expect(actual).toEqual({
        txHash: '0xabc',
        blockNumber: 100,
        alreadySealed: false,
      });
      expect(mockRegisterCandidates).toHaveBeenCalledWith(42, [101, 202]);
    });

    it('throws when blockchain env is missing', async () => {
      mockConfig.get.mockImplementation(() => undefined);

      await expect(service.registerCandidates(42, [101])).rejects.toThrow(
        ServiceUnavailableException,
      );
    });

    it('treats CandidateSetSealed as idempotent, not an error', async () => {
      mockRegisterCandidates.mockRejectedValue(
        new Error('execution reverted: CandidateSetSealed(42)'),
      );

      const actual = await service.registerCandidates(42, [101]);

      expect(actual).toEqual({
        txHash: '',
        blockNumber: 0,
        alreadySealed: true,
      });
    });

    it('maps ReservedCandidateId to a 422 with a helpful message', async () => {
      mockRegisterCandidates.mockRejectedValue(
        new Error('execution reverted: ReservedCandidateId(101)'),
      );

      await expect(service.registerCandidates(42, [101])).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('maps AccessControl revert to a helpful role message', async () => {
      mockRegisterCandidates.mockRejectedValue(
        new Error('AccessControlUnauthorizedAccount'),
      );

      await expect(service.registerCandidates(42, [101])).rejects.toThrow(
        /ELECTION_ADMIN_ROLE/,
      );
    });

    it('treats CandidateSetSealed as idempotent when only raw revert .data is present (real send() shape)', async () => {
      // ethers never populates .message with the decoded error name for a
      // real send() estimateGas failure — only .data carries the selector.
      const rawError = Object.assign(
        new Error('execution reverted (unknown custom error)'),
        {
          data: '0xa71d1be20000000000000000000000000000000000000000000000000000000000000010',
        },
      );
      mockRegisterCandidates.mockRejectedValue(rawError);

      const actual = await service.registerCandidates(42, [101]);

      expect(actual).toEqual({
        txHash: '',
        blockNumber: 0,
        alreadySealed: true,
      });
    });

    it('maps ReservedCandidateId from raw revert .data (real send() shape)', async () => {
      const rawError = Object.assign(
        new Error('execution reverted (unknown custom error)'),
        {
          data: '0x1452bb320000000000000000000000000000000000000000000000000000000000000065',
        },
      );
      mockRegisterCandidates.mockRejectedValue(rawError);

      await expect(service.registerCandidates(42, [101])).rejects.toThrow(
        UnprocessableEntityException,
      );
    });
  });

  describe('syncElectionWindow — VOTAR-321', () => {
    const startTime = new Date('2026-07-15T10:00:00Z');
    const endTime = new Date('2026-07-15T18:00:00Z');

    it('syncs the voting window on success', async () => {
      const actual = await service.syncElectionWindow(42, startTime, endTime);

      expect(actual.txHash).toBe('0xabc');
      expect(actual.blockNumber).toBe(100);
      expect(mockSetElectionWindow).toHaveBeenCalledWith(
        42,
        Math.floor(startTime.getTime() / 1000),
        Math.floor(endTime.getTime() / 1000),
      );
    });

    it('treats a ConfigLocked revert as a no-op (idempotent retry, VOTAR-327)', async () => {
      mockSetElectionWindow.mockRejectedValue(
        new Error('execution reverted: ConfigLocked(42)'),
      );

      const actual = await service.syncElectionWindow(42, startTime, endTime);

      expect(actual).toEqual({ txHash: '', blockNumber: 0 });
    });
  });

  describe('lockElectionWindow — VOTAR-327', () => {
    it('locks the voting window and returns tx metadata on success', async () => {
      const actual = await service.lockElectionWindow(42);

      expect(actual).toEqual({
        txHash: '0xabc',
        blockNumber: 100,
        alreadyLocked: false,
      });
      expect(mockLockConfigMerkle).toHaveBeenCalledWith(42);
    });

    it('keeps opening compatible with a legacy store without lockConfig', async () => {
      mockIsConfigLockedMerkle.mockRejectedValue(
        Object.assign(new Error('missing revert data'), {
          code: 'CALL_EXCEPTION',
        }),
      );

      const actual = await service.lockElectionWindow(42);

      expect(actual).toEqual({
        txHash: '',
        blockNumber: 0,
        alreadyLocked: true,
      });
      expect(mockLockConfigMerkle).not.toHaveBeenCalled();
    });

    it('treats ethers v6 empty revert data ("0x") on isConfigLocked as legacy store', async () => {
      mockIsConfigLockedMerkle.mockRejectedValue(
        Object.assign(
          new Error(
            'execution reverted (no data present; likely require(false) occurred)',
          ),
          {
            code: 'CALL_EXCEPTION',
            data: '0x',
            reason: 'require(false)',
          },
        ),
      );

      const actual = await service.lockElectionWindow(42);

      expect(actual).toEqual({
        txHash: '',
        blockNumber: 0,
        alreadyLocked: true,
      });
      expect(mockLockConfigMerkle).not.toHaveBeenCalled();
    });

    it('fails closed when isConfigLocked reverts with actual revert payload', async () => {
      mockIsConfigLockedMerkle.mockRejectedValue(
        Object.assign(new Error('execution reverted'), {
          code: 'CALL_EXCEPTION',
          data: '0x08c379a0',
        }),
      );

      await expect(service.lockElectionWindow(42)).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(mockLockConfigMerkle).not.toHaveBeenCalled();
    });

    it('does not send lockConfig when the window is already locked', async () => {
      mockIsConfigLockedMerkle.mockResolvedValue(true);

      const actual = await service.lockElectionWindow(42);

      expect(actual.alreadyLocked).toBe(true);
      expect(mockLockConfigMerkle).not.toHaveBeenCalled();
    });

    it('throws when blockchain env is missing', async () => {
      mockConfig.get.mockImplementation(() => undefined);

      await expect(service.lockElectionWindow(42)).rejects.toThrow(
        ServiceUnavailableException,
      );
    });

    it('treats ConfigLocked as idempotent, not an error', async () => {
      mockLockConfigMerkle.mockRejectedValue(
        new Error('execution reverted: ConfigLocked(42)'),
      );

      const actual = await service.lockElectionWindow(42);

      expect(actual).toEqual({
        txHash: '',
        blockNumber: 0,
        alreadyLocked: true,
      });
    });

    it('treats ConfigLocked as idempotent when only raw revert .data is present (real send() shape)', async () => {
      const rawError = Object.assign(
        new Error('execution reverted (unknown custom error)'),
        {
          // ConfigLocked(uint256) encoded with electionId=42.
          data: '0x9b4a661a000000000000000000000000000000000000000000000000000000000000002a',
        },
      );
      mockLockConfigMerkle.mockRejectedValue(rawError);

      const actual = await service.lockElectionWindow(42);

      expect(actual).toEqual({
        txHash: '',
        blockNumber: 0,
        alreadyLocked: true,
      });
    });

    it('maps AccessControl revert to a helpful role message', async () => {
      mockLockConfigMerkle.mockRejectedValue(
        new Error('AccessControlUnauthorizedAccount'),
      );

      await expect(service.lockElectionWindow(42)).rejects.toThrow(
        /ELECTION_ADMIN_ROLE/,
      );
    });
  });

  describe('lockRevoteConfig — VOTAR-327', () => {
    beforeEach(() => {
      mockContratoBlockchain.getElectionFactory.mockResolvedValue({
        direccionContrato: '0x3333333333333333333333333333333333333333',
      });
    });

    it('locks the RevoteConfig audit trail and returns tx metadata on success', async () => {
      const actual = await service.lockRevoteConfig(42);

      expect(actual).toEqual({
        txHash: '0xabc',
        blockNumber: 100,
        alreadyLocked: false,
      });
      expect(mockLockConfigFactory).toHaveBeenCalledWith(42);
    });

    it('keeps opening compatible with a legacy factory without lockConfig', async () => {
      mockIsConfigLockedFactory.mockRejectedValue(
        Object.assign(new Error('missing revert data'), {
          code: 'CALL_EXCEPTION',
        }),
      );

      const actual = await service.lockRevoteConfig(42);

      expect(actual).toEqual({
        txHash: '',
        blockNumber: 0,
        alreadyLocked: true,
      });
      expect(mockLockConfigFactory).not.toHaveBeenCalled();
    });

    it('treats ethers v6 empty revert data ("0x") on factory isConfigLocked as legacy factory', async () => {
      mockIsConfigLockedFactory.mockRejectedValue(
        Object.assign(
          new Error(
            'execution reverted (no data present; likely require(false) occurred)',
          ),
          {
            code: 'CALL_EXCEPTION',
            data: '0x',
            reason: 'require(false)',
          },
        ),
      );

      const actual = await service.lockRevoteConfig(42);

      expect(actual).toEqual({
        txHash: '',
        blockNumber: 0,
        alreadyLocked: true,
      });
      expect(mockLockConfigFactory).not.toHaveBeenCalled();
    });

    it('fails closed when factory isConfigLocked reverts with actual revert payload', async () => {
      mockIsConfigLockedFactory.mockRejectedValue(
        Object.assign(new Error('execution reverted'), {
          code: 'CALL_EXCEPTION',
          data: '0x08c379a0',
        }),
      );

      await expect(service.lockRevoteConfig(42)).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(mockLockConfigFactory).not.toHaveBeenCalled();
    });

    it('does not send lockConfig when the revote config is already locked', async () => {
      mockIsConfigLockedFactory.mockResolvedValue(true);

      const actual = await service.lockRevoteConfig(42);

      expect(actual.alreadyLocked).toBe(true);
      expect(mockLockConfigFactory).not.toHaveBeenCalled();
    });

    it('throws when blockchain env is missing', async () => {
      mockConfig.get.mockImplementation(() => undefined);

      await expect(service.lockRevoteConfig(42)).rejects.toThrow(
        ServiceUnavailableException,
      );
    });

    it('treats ConfigLocked as idempotent, not an error', async () => {
      mockLockConfigFactory.mockRejectedValue(
        new Error('execution reverted: ConfigLocked(42)'),
      );

      const actual = await service.lockRevoteConfig(42);

      expect(actual).toEqual({
        txHash: '',
        blockNumber: 0,
        alreadyLocked: true,
      });
    });

    it('maps ElectionDoesNotExist to a 422 with a helpful message', async () => {
      mockLockConfigFactory.mockRejectedValue(
        new Error('execution reverted: ElectionDoesNotExist(42)'),
      );

      await expect(service.lockRevoteConfig(42)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });

    it('maps AccessControl revert to a helpful role message', async () => {
      mockLockConfigFactory.mockRejectedValue(
        new Error('AccessControlUnauthorizedAccount'),
      );

      await expect(service.lockRevoteConfig(42)).rejects.toThrow(
        /DEFAULT_ADMIN_ROLE/,
      );
    });
  });

  describe('participation queries — VOTAR-365', () => {
    it('getParticipationStats returns aggregate tallies without nullifiers', async () => {
      const actual = await service.getParticipationStats(7);

      expect(actual).toEqual({
        totalVotes: 25,
        blankVotes: 0,
        nullVotes: 0,
      });
      expect(actual).not.toHaveProperty('voterHash');
      expect(actual).not.toHaveProperty('nullifier');
      expect(mockGetParticipationStats).toHaveBeenCalledWith(7);
    });

    it('getVotesByCandidate returns on-chain tally', async () => {
      const actual = await service.getVotesByCandidate(7, 101);
      expect(actual).toBe(10);
      expect(mockGetVotesByCandidate).toHaveBeenCalledWith(7, 101);
    });

    it('getVotesByCandidates deduplicates ids and reads them in bounded batches', async () => {
      let active = 0;
      let maxActive = 0;
      mockGetVotesByCandidate.mockImplementation(
        async (_electionId: number, candidateId: number) => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          await Promise.resolve();
          active -= 1;
          return BigInt(candidateId);
        },
      );

      const actual = await service.getVotesByCandidates(
        7,
        [101, 102, 103, 104, 105, 101],
      );

      expect(actual).toEqual(
        new Map([
          [101, 101],
          [102, 102],
          [103, 103],
          [104, 104],
          [105, 105],
        ]),
      );
      expect(mockGetVotesByCandidate).toHaveBeenCalledTimes(5);
      expect(maxActive).toBeLessThanOrEqual(4);
    });

    it('getVoteCastTimeline builds hourly buckets from first votes only', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      mockRegistryQueryFilter.mockResolvedValue([
        {
          args: {
            voterHash: '0xaaa',
            isOverwrite: false,
          },
          blockNumber: 1,
        },
        {
          args: {
            voterHash: '0xaaa',
            isOverwrite: true,
          },
          blockNumber: 2,
        },
        {
          args: {
            voterHash: '0xbbb',
            isOverwrite: false,
          },
          blockNumber: 3,
        },
      ]);
      mockGetBlock.mockResolvedValue({ timestamp: nowSec - 1800 });

      const actual = await service.getVoteCastTimeline(7, 2);

      expect(actual).toHaveLength(2);
      expect(actual[1].acumulado).toBe(2);
      expect(actual.reduce((sum, point) => sum + point.nuevos, 0)).toBe(2);
      const serialized = JSON.stringify(actual);
      expect(serialized).not.toMatch(/0xaaa|0xbbb/);
    });

    it('getRevoteStats returns aggregates from AuditViewContract (VOTAR-329)', async () => {
      const actual = await service.getRevoteStats(7);

      expect(actual).toEqual({
        totalRevotes: 30,
        uniqueVoters: 70,
        overwriteRatio: 0.3,
      });
      expect(mockGetRevoteStats).toHaveBeenCalledWith(7);
    });

    it('getRevoteStats falls back to indexed txs when AuditView lacks selector', async () => {
      const callException = Object.assign(
        new Error(
          'missing revert data (action="call", data=null, reason=null, code=CALL_EXCEPTION, version=6.17.0)',
        ),
        { code: 'CALL_EXCEPTION' },
      );
      mockGetRevoteStats.mockRejectedValueOnce(callException);
      mockTransaccionBlockchain.buildRevoteStatsFromIndex.mockResolvedValueOnce(
        {
          totalRevotes: 3,
          uniqueVoters: 2,
          overwriteRatio: 0.6,
        },
      );

      const actual = await service.getRevoteStats(7);

      expect(actual).toEqual({
        totalRevotes: 3,
        uniqueVoters: 2,
        overwriteRatio: 0.6,
      });
      expect(
        mockTransaccionBlockchain.buildRevoteStatsFromIndex,
      ).toHaveBeenCalledWith(7);
    });

    it('getRevoteStats rethrows non-selector blockchain failures', async () => {
      mockGetRevoteStats.mockRejectedValueOnce(
        new Error('network timeout contacting RPC'),
      );

      await expect(service.getRevoteStats(7)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(
        mockTransaccionBlockchain.buildRevoteStatsFromIndex,
      ).not.toHaveBeenCalled();
    });

    it('scanElectionTransactionHistory returns chronological audit entries (VOTAR-373)', async () => {
      const txHash = '0x' + '11'.repeat(32);
      mockBallotQueryFilter.mockResolvedValue([
        {
          transactionHash: txHash,
          blockNumber: 100,
          index: 0,
          eventName: 'SignedVoteCast',
          args: { electionId: 7n },
        },
      ]);
      mockRegistryQueryFilter.mockImplementation(
        (filter: { type?: string }) => {
          if (filter?.type === 'VoteCast') {
            return Promise.resolve([
              {
                transactionHash: txHash,
                blockNumber: 100,
                index: 1,
                eventName: 'VoteCast',
                args: { candidateId: 3n, isOverwrite: false },
              },
            ]);
          }
          return Promise.resolve([]);
        },
      );
      mockMerkleQueryFilter.mockResolvedValue([
        {
          transactionHash: '0x' + '22'.repeat(32),
          blockNumber: 50,
          index: 0,
          eventName: 'RootPublished',
          args: { electionId: 7n },
        },
      ]);
      mockGetBlock.mockResolvedValue({ timestamp: 1700000000 });

      const actual = await service.scanElectionTransactionHistory(7);

      expect(actual).toHaveLength(2);
      expect(actual[0].numeroBloque).toBe(100);
      expect(actual[0].hashTransaccion).toBe(txHash);
      expect(actual[1].numeroBloque).toBe(50);
      expect(actual[0].explorerUrl).toBe(
        `https://sepolia.etherscan.io/tx/${txHash}`,
      );
      expect(actual[0].descripcionLegible).toContain('Sufragio');
      expect(JSON.stringify(actual)).not.toMatch(
        /nullifier|voterHash|selectionHash/i,
      );
    });

    it('resolveElectionContracts prefers the election factory over legacy env addresses', async () => {
      mockConfig.get.mockImplementation((key: string) => {
        const values: Record<string, string> = {
          SEPOLIA_RPC_URL: 'https://sepolia.example.com',
          MERKLE_ROOT_STORE_ADDRESS:
            '0x55d1d115309872C16B9646362C82fFa246F3F652',
          PRIVATE_KEY: '0x' + '1'.repeat(64),
          BALLOT_CONTRACT_ADDRESS: '0x5FbDB2315678afecb367f032d93F642f64180aa3',
          VOTE_REGISTRY_CONTRACT_ADDRESS:
            '0x7777777777777777777777777777777777777777',
          AUDIT_VIEW_CONTRACT_ADDRESS:
            '0x8888888888888888888888888888888888888888',
          ETHERSCAN_BASE_URL: 'https://sepolia.etherscan.io',
        };
        return values[key];
      });
      mockContratoBlockchain.getElectionFactory.mockResolvedValue({
        direccionContrato: '0x3333333333333333333333333333333333333333',
      });
      mockGetElection.mockResolvedValue({
        ballot: '0x4444444444444444444444444444444444444444',
        voteRegistry: '0x5555555555555555555555555555555555555555',
        auditView: '0x6666666666666666666666666666666666666666',
        exists: true,
      });

      const actual = await service.resolveElectionContracts(9);

      expect(actual.auditView).toBe(
        '0x6666666666666666666666666666666666666666',
      );
      expect(mockGetElection).toHaveBeenCalledWith(9);
    });

    it('coalesces and caches election contract resolution', async () => {
      mockConfig.get.mockImplementation((key: string) => {
        if (key === 'SEPOLIA_RPC_URL') return 'https://sepolia.example.com';
        return undefined;
      });
      mockContratoBlockchain.getElectionFactory.mockResolvedValue({
        direccionContrato: '0x3333333333333333333333333333333333333333',
      });
      mockGetElection.mockResolvedValue({
        ballot: '0x4444444444444444444444444444444444444444',
        voteRegistry: '0x5555555555555555555555555555555555555555',
        auditView: '0x6666666666666666666666666666666666666666',
        exists: true,
      });

      const [first, second] = await Promise.all([
        service.resolveElectionContracts(9),
        service.resolveElectionContracts(9),
      ]);
      const third = await service.resolveElectionContracts(9);

      expect(first).toEqual(second);
      expect(third).toEqual(first);
      expect(mockGetElection).toHaveBeenCalledTimes(1);
    });

    it('evicts a failed election contract resolution so the next request can recover', async () => {
      mockConfig.get.mockImplementation((key: string) => {
        if (key === 'SEPOLIA_RPC_URL') return 'https://sepolia.example.com';
        return undefined;
      });
      mockGetElection
        .mockRejectedValueOnce(new Error('read ECONNRESET'))
        .mockResolvedValueOnce({
          ballot: '0x4444444444444444444444444444444444444444',
          voteRegistry: '0x5555555555555555555555555555555555555555',
          auditView: '0x6666666666666666666666666666666666666666',
          exists: true,
        });

      await expect(service.resolveElectionContracts(9)).rejects.toThrow(
        ServiceUnavailableException,
      );
      await expect(service.resolveElectionContracts(9)).resolves.toMatchObject({
        auditView: '0x6666666666666666666666666666666666666666',
      });
      expect(mockGetElection).toHaveBeenCalledTimes(2);
    });

    it('resolveAuditViewAddress never falls back to the admin EOA', async () => {
      mockConfig.get.mockImplementation((key: string) => {
        const values: Record<string, string> = {
          SEPOLIA_RPC_URL: 'https://sepolia.example.com',
          ADMIN_MULTISIG_ADDRESS: '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266',
        };
        return values[key];
      });
      mockGetElection.mockResolvedValue({
        ballot: '0x4444444444444444444444444444444444444444',
        voteRegistry: '0x5555555555555555555555555555555555555555',
        auditView: '0x6666666666666666666666666666666666666666',
        exists: true,
      });

      await expect(service.resolveAuditViewAddress(15)).resolves.toBe(
        '0x6666666666666666666666666666666666666666',
      );
      expect(mockGetElection).toHaveBeenCalledWith(15);
    });

    it('resolveElectionContracts uses legacy env addresses when no factory is registered', async () => {
      mockConfig.get.mockImplementation((key: string) => {
        const values: Record<string, string> = {
          SEPOLIA_RPC_URL: 'http://127.0.0.1:8545',
          BALLOT_CONTRACT_ADDRESS: '0x4444444444444444444444444444444444444444',
          VOTE_REGISTRY_CONTRACT_ADDRESS:
            '0x5555555555555555555555555555555555555555',
          AUDIT_VIEW_CONTRACT_ADDRESS:
            '0x6666666666666666666666666666666666666666',
        };
        return values[key];
      });
      mockContratoBlockchain.getElectionFactory.mockRejectedValue(
        new NotFoundException(),
      );

      await expect(service.resolveElectionContracts(9)).resolves.toEqual({
        ballot: '0x4444444444444444444444444444444444444444',
        voteRegistry: '0x5555555555555555555555555555555555555555',
        auditView: '0x6666666666666666666666666666666666666666',
      });
      expect(mockGetElection).not.toHaveBeenCalled();
    });

    it('resolveElectionContracts throws 422 when factory has no deployment', async () => {
      mockConfig.get.mockImplementation((key: string) => {
        if (key === 'SEPOLIA_RPC_URL') return 'https://sepolia.example.com';
        return undefined;
      });
      mockContratoBlockchain.getElectionFactory.mockResolvedValue({
        direccionContrato: '0x3333333333333333333333333333333333333333',
      });
      mockGetElection.mockResolvedValue({
        ballot: '0x0000000000000000000000000000000000000000',
        voteRegistry: '0x0000000000000000000000000000000000000000',
        auditView: '0x0000000000000000000000000000000000000000',
        exists: false,
      });

      await expect(service.resolveElectionContracts(9)).rejects.toThrow(
        UnprocessableEntityException,
      );
    });
  });
});
