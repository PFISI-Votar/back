import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { Readable } from 'node:stream';
import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Contract,
  Interface,
  Wallet,
  type ContractTransactionReceipt,
  type ContractTransactionResponse,
} from 'ethers';
import { BlockchainService } from '@/blockchain/blockchain.service';
import { RpcProviderFactory } from '@/blockchain/rpc/rpc-provider.factory';
import { TransaccionBlockchainService } from '@/blockchain/services/transaccion-blockchain.service';
import { CategoriasService } from '@/categoria/categoria.service';
import {
  sanitizeOptionalPlainText,
  sanitizePlainText,
} from '@/common/utils/sanitize-plain-text.util';
import { isUtcIso8601DateTime } from '@/common/validators/is-utc-iso8601.decorator';
import { CandidatoService } from '@/eleccion/candidato/services/candidato.service';
import { MetodoAutenticacion } from '@/eleccion/configuracion-comicio/enums/metodo-autenticacion.enum';
import { ConfiguracionComicioService } from '@/eleccion/configuracion-comicio/services/configuracion-comicio.service';
import { OBSERVACION_LOGIN_MAX_LENGTH } from '@/eleccion/constants/observacion-login.constant';
import { CrearEleccionDto } from '@/eleccion/dto/crear-eleccion.dto';
import { TipoVotacion } from '@/eleccion/enums/tipo-votacion.enum';
import { CrearEleccionValidationException } from '@/eleccion/exceptions/crear-eleccion-validation.exception';
import { ListaService } from '@/eleccion/lista/services/lista.service';
import { OficializacionService } from '@/eleccion/lista/services/oficializacion.service';
import { AperturaComicioService } from '@/eleccion/services/apertura-comicio.service';
import { EleccionesService } from '@/eleccion/services/eleccion.service';
import { EscrutinioCacheService } from '@/escrutinio/services/escrutinio-cache.service';
import { EscrutinioService } from '@/escrutinio/services/escrutinio.service';
import { CriterioHashPadron } from '@/padron/enums/criterio-hash-padron.enum';
import { MerkleTreeEstado } from '@/padron/enums/merkle-tree-estado.enum';
import { PadronService } from '@/padron/padron.service';
import { PadronAuditContext } from '@/padron/interfaces/padron.service.interface';
import {
  esArchivoPadronSoportado,
  extraerFilasIdentidad,
  validarMagicBytesPadron,
} from '@/padron/utils/parse-padron-archivo.util';
import { VaultService } from '@/vault/vault.service';
import { ReciboService } from '@/voto/services/recibo.service';
import {
  DEFAULT_DESCRIPCION_COMICIO,
  DEFAULT_NOMBRE_COMICIO,
  DEMO_CATEGORIAS,
  DEMO_LISTAS,
  buildDefaultWindow,
  buildLocalMerkleTreeFromHashes,
  buildSelectionPayloadAndCandidateIds,
  buildSignedVoteBundle,
  computeExcludedLeafHashes,
  normalizeExcludedDnis,
  pickBallotChoice,
  renderCandidateAvatarPng,
  renderListLogoPng,
  resolveDefaultBatchSize,
  selectLeavesForDemoVoting,
  selectSampleIndices,
  type DemoCandidatoCreado,
  type DemoListaCreada,
  type LocalMerkleTree,
  type SignedVoteBundle,
} from '@/demo-comicio/demo-comicio.helpers';
import { CrearComicioDemoDto } from '@/demo-comicio/dto/crear-comicio-demo.dto';
import {
  DemoComicioJobResponseDto,
  DemoComicioJobStatus,
  DemoComicioResultDto,
} from '@/demo-comicio/dto/demo-comicio-job-response.dto';

const TOTAL_STEPS = 11;
const STATE_TOKEN_TTL_MS = 2 * 60 * 60 * 1000;
const PRIVATE_KEY_REGEX = /^0x[0-9a-fA-F]{64}$/;

const VALID_PHASES = new Set<string>([
  'listas',
  'oficializar',
  'publicar_merkle',
  'abrir',
  'preparar_votos',
  'emitir_votos',
  'verificar',
]);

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

interface BallotCastVoteContract {
  VALIDATOR_ROLE(): Promise<string>;
  hasRole(role: string, account: string): Promise<boolean>;
  hasVoted(electionId: number, voterLeaf: string): Promise<boolean>;
  castSignedVote: ((
    vote: SignedVoteBundle['voteInput'],
    merkleProof: string[],
    signature: string,
    validatorSignature: string,
    txParams?: { nonce?: number; gasLimit?: bigint },
  ) => Promise<ContractTransactionResponse>) & {
    estimateGas(
      vote: SignedVoteBundle['voteInput'],
      merkleProof: string[],
      signature: string,
      validatorSignature: string,
    ): Promise<bigint>;
  };
  interface: Interface;
}

interface VoteRegistryDemoContract {
  getParticipationStats(electionId: number): Promise<[bigint, bigint, bigint]>;
  getTally(electionId: number, candidateId: number): Promise<bigint>;
  verifyReceipt(receiptHash: string): Promise<boolean>;
}

type DemoComicioPhase =
  | 'listas'
  | 'oficializar'
  | 'publicar_merkle'
  | 'abrir'
  | 'preparar_votos'
  | 'emitir_votos'
  | 'verificar';

interface DemoSampleCastRecord {
  voterLeaf: string;
  nullifier: string;
  txHash: string;
}

interface DemoComicioStatePayload {
  v: 1;
  jobId: string;
  actorId: string;
  idEleccion: number;
  createdAt: string;
  exp: number;
  nextPhase: DemoComicioPhase;
  listaIndex: number;
  excludedLeafHashes: string[];
  excepcionesSolicitadas: number;
  excepcionesEnPadron: number;
  cantidadVotos?: number;
  totalPadron: number;
  merkleRoot: string;
  ballotAddress?: string;
  voteRegistryAddress?: string;
  auditViewAddress?: string | null;
  gasLimit?: string;
  permitirVotoNulo?: boolean;
  selectedLeafIndices?: number[];
  protectedLeafIndices?: number[];
  sampleUnvotedLeafIndex?: number | null;
  votantesLibres?: number;
  votesCastCount?: number;
  expectedByListId?: Record<string, number>;
  expectedByCandidateId?: Record<string, number>;
  expectedBlank?: number;
  expectedNull?: number;
  sampleCastRecords?: DemoSampleCastRecord[];
}

interface PreparedDemoExecution {
  eleccionDto: CrearEleccionDto;
  archivoPadron: Express.Multer.File;
  excludedLeafHashes: Set<string>;
  excepcionesSolicitadas: number;
  cantidadVotos?: number;
  auditContext: PadronAuditContext;
  relayerKey: string;
  validatorKey: string;
  rpcUrl: string;
}

const PHASE_START_STEP: Record<DemoComicioPhase, number> = {
  listas: 4,
  oficializar: 5,
  publicar_merkle: 6,
  abrir: 7,
  preparar_votos: 8,
  emitir_votos: 10,
  verificar: 11,
};

const sleep = (ms: number): Promise<void> =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

@Injectable()
export class DemoComicioService {
  private readonly logger = new Logger(DemoComicioService.name);

  constructor(
    private readonly eleccionesService: EleccionesService,
    private readonly categoriasService: CategoriasService,
    private readonly listaService: ListaService,
    private readonly candidatoService: CandidatoService,
    private readonly oficializacionService: OficializacionService,
    private readonly padronService: PadronService,
    private readonly aperturaComicioService: AperturaComicioService,
    private readonly configuracionComicioService: ConfiguracionComicioService,
    private readonly blockchainService: BlockchainService,
    private readonly transaccionBlockchainService: TransaccionBlockchainService,
    private readonly rpcProviderFactory: RpcProviderFactory,
    private readonly reciboService: ReciboService,
    private readonly escrutinioService: EscrutinioService,
    private readonly escrutinioCacheService: EscrutinioCacheService,
    private readonly vaultService: VaultService,
    private readonly configService: ConfigService,
  ) {}

  async iniciarCreacionDemo(
    archivo: Express.Multer.File | undefined,
    dto: CrearComicioDemoDto,
    auditContext: PadronAuditContext,
  ): Promise<DemoComicioJobResponseDto> {
    const prepared = this.validateAndPrepare(archivo, dto, auditContext);
    const jobId = randomUUID();
    const createdAt = new Date().toISOString();
    const logs: string[] = [];
    let currentStep = 1;
    let idEleccion: number | null = null;

    try {
      this.appendStepLog(logs, 1, 'Creando comicio en borrador…');
      const eleccion = await this.eleccionesService.crearEleccion(
        prepared.eleccionDto,
      );
      idEleccion = eleccion.idEleccion;
      logs.push(
        `✓ Comicio #${idEleccion} creado (${eleccion.tipoVotacion} | ${eleccion.metodosAutenticacion.join(', ')})`,
      );

      currentStep = 2;
      this.appendStepLog(logs, 2, 'Creando categorías / cargos electorales…');
      for (const catSpec of DEMO_CATEGORIAS) {
        await this.categoriasService.crearCategoria(idEleccion, catSpec);
      }
      logs.push(
        `✓ ${DEMO_CATEGORIAS.length} categorías creadas (${DEMO_CATEGORIAS.map((c) => c.nombre).join(', ')})`,
      );

      currentStep = 3;
      this.appendStepLog(
        logs,
        3,
        'Importando padrón por DNI y generando árbol Merkle…',
      );
      const importRes = await this.padronService.importarPadron(
        idEleccion,
        prepared.archivoPadron,
        prepared.auditContext,
        CriterioHashPadron.DNI,
      );

      const merkleRes = await this.padronService.obtenerMerkle(idEleccion);
      if (merkleRes.estado !== MerkleTreeEstado.GENERADO) {
        throw new Error(
          `Estado inesperado del árbol Merkle: ${merkleRes.estado}`,
        );
      }
      logs.push(
        `✓ Padrón importado: ${importRes.totalImportados} votantes (${importRes.totalOmitidos} omitidos) | root=${merkleRes.merkleRoot}`,
      );

      const nextState: DemoComicioStatePayload = {
        v: 1,
        jobId,
        actorId: auditContext.actorId,
        idEleccion,
        createdAt,
        exp: Date.now() + STATE_TOKEN_TTL_MS,
        nextPhase: 'listas',
        listaIndex: 0,
        excludedLeafHashes: [...prepared.excludedLeafHashes],
        excepcionesSolicitadas: prepared.excepcionesSolicitadas,
        excepcionesEnPadron: 0,
        cantidadVotos: prepared.cantidadVotos,
        totalPadron: merkleRes.totalHojas,
        merkleRoot: merkleRes.merkleRoot,
      };

      return this.buildJobResponse({
        jobId,
        status: 'RUNNING',
        stepIndex: 3,
        stepLabel: `Cargando listas, candidatos e imágenes electorales (1/${DEMO_LISTAS.length})…`,
        idEleccion,
        logs,
        stateToken: this.signStateToken(nextState),
        createdAt,
      });
    } catch (err: unknown) {
      return this.buildFailedResponse({
        jobId,
        stepIndex: currentStep,
        idEleccion,
        logs,
        err,
        createdAt,
      });
    } finally {
      // Liberar buffer en memoria inmediatamente después de importar o fallar.
      prepared.archivoPadron.buffer = Buffer.alloc(0);
    }
  }

  async avanzarCreacionDemo(
    stateToken: string,
    auditContext: PadronAuditContext,
  ): Promise<DemoComicioJobResponseDto> {
    const state = this.verifyStateToken(stateToken, auditContext.actorId);
    const logs: string[] = [];
    let currentStep = PHASE_START_STEP[state.nextPhase];

    try {
      switch (state.nextPhase) {
        case 'listas':
          return await this.runPhaseListas(state, logs);
        case 'oficializar':
          return await this.runPhaseOficializar(state, logs);
        case 'publicar_merkle':
          return await this.runPhasePublicarMerkle(state, logs);
        case 'abrir':
          return await this.runPhaseAbrir(state, auditContext, logs);
        case 'preparar_votos': {
          const onStep9 = () => {
            currentStep = 9;
          };
          return await this.runPhasePrepararVotos(state, logs, onStep9);
        }
        case 'emitir_votos':
          return await this.runPhaseEmitirVotos(state, logs);
        case 'verificar':
          return await this.runPhaseVerificar(state, logs);
      }
    } catch (err: unknown) {
      return this.buildFailedResponse({
        jobId: state.jobId,
        stepIndex: currentStep,
        idEleccion: state.idEleccion,
        logs,
        err,
        createdAt: state.createdAt,
      });
    }
  }

  private async runPhaseListas(
    state: DemoComicioStatePayload,
    logs: string[],
  ): Promise<DemoComicioJobResponseDto> {
    if (state.listaIndex < 0 || state.listaIndex >= DEMO_LISTAS.length) {
      throw new BadRequestException('Índice de lista inválido en stateToken.');
    }

    if (state.listaIndex === 0) {
      this.appendStepLog(
        logs,
        4,
        'Cargando listas, candidatos e imágenes electorales…',
      );
    }

    const categorias = await this.categoriasService.listarCategorias(
      state.idEleccion,
    );
    const categoriaByRol = new Map<string, number>(
      categorias.map((c) => [c.nombre, c.idCategoria]),
    );

    const listaSpec = DEMO_LISTAS[state.listaIndex];
    const [logoPng, avatarPngs] = await Promise.all([
      renderListLogoPng(listaSpec),
      Promise.all(
        listaSpec.candidatos.map((candSpec) =>
          renderCandidateAvatarPng(listaSpec, candSpec),
        ),
      ),
    ]);

    const lista = await this.listaService.create(state.idEleccion, {
      nombre: listaSpec.nombre,
      sigla: listaSpec.sigla,
      color: listaSpec.color,
    });
    await this.listaService.updateLogo(
      lista.idLista,
      this.createSyntheticMulterFile({
        buffer: logoPng,
        fieldname: 'logo',
        originalname: `logo-${listaSpec.sigla.toLowerCase()}.png`,
        mimetype: 'image/png',
      }),
    );

    for (let idx = 0; idx < listaSpec.candidatos.length; idx++) {
      const candSpec = listaSpec.candidatos[idx];
      const idCategoria = categoriaByRol.get(candSpec.rol);
      if (!idCategoria) {
        throw new Error(`Rol "${candSpec.rol}" sin categoría creada.`);
      }
      const cand = await this.candidatoService.create(lista.idLista, {
        nombre: candSpec.nombre,
        apellido: candSpec.apellido,
        idCategoria,
        orden: idx + 1,
        datosAdicionales: {},
      });
      await this.candidatoService.updateFoto(
        cand.idCandidato,
        this.createSyntheticMulterFile({
          buffer: avatarPngs[idx],
          fieldname: 'foto',
          originalname: `candidato-${cand.idCandidato}.png`,
          mimetype: 'image/png',
        }),
      );
    }

    logs.push(
      `  ✓ Lista ${listaSpec.sigla} (${listaSpec.candidatos.length} candidatos)`,
    );

    const nextListaIndex = state.listaIndex + 1;
    if (nextListaIndex < DEMO_LISTAS.length) {
      const nextState: DemoComicioStatePayload = {
        ...state,
        exp: Date.now() + STATE_TOKEN_TTL_MS,
        nextPhase: 'listas',
        listaIndex: nextListaIndex,
      };
      return this.buildJobResponse({
        jobId: state.jobId,
        status: 'RUNNING',
        stepIndex: 4,
        stepLabel: `Cargando listas, candidatos e imágenes electorales (${nextListaIndex + 1}/${DEMO_LISTAS.length})…`,
        idEleccion: state.idEleccion,
        logs,
        stateToken: this.signStateToken(nextState),
        createdAt: state.createdAt,
      });
    }

    const totalCandidatos = DEMO_LISTAS.reduce(
      (acc, l) => acc + l.candidatos.length,
      0,
    );
    logs.push(
      `✓ ${DEMO_LISTAS.length} listas y ${totalCandidatos} candidatos cargados con imágenes`,
    );

    const nextState: DemoComicioStatePayload = {
      ...state,
      exp: Date.now() + STATE_TOKEN_TTL_MS,
      nextPhase: 'oficializar',
      listaIndex: nextListaIndex,
    };
    return this.buildJobResponse({
      jobId: state.jobId,
      status: 'RUNNING',
      stepIndex: 4,
      stepLabel: 'Oficializando comicio y desplegando contratos on-chain…',
      idEleccion: state.idEleccion,
      logs,
      stateToken: this.signStateToken(nextState),
      createdAt: state.createdAt,
    });
  }

  private async runPhaseOficializar(
    state: DemoComicioStatePayload,
    logs: string[],
  ): Promise<DemoComicioJobResponseDto> {
    this.appendStepLog(
      logs,
      5,
      'Oficializando comicio y desplegando contratos on-chain…',
    );
    const oficializarRes = await this.oficializacionService.oficializar(
      state.idEleccion,
    );
    if (!oficializarRes.onChainDesplegado) {
      logs.push('  Reintentando despliegue on-chain…');
      await this.oficializacionService.reintentarDespliegueOnChain(
        state.idEleccion,
      );
    }
    logs.push(`✓ Comicio oficializado (${oficializarRes.estado})`);

    const nextState: DemoComicioStatePayload = {
      ...state,
      exp: Date.now() + STATE_TOKEN_TTL_MS,
      nextPhase: 'publicar_merkle',
    };
    return this.buildJobResponse({
      jobId: state.jobId,
      status: 'RUNNING',
      stepIndex: 5,
      stepLabel: 'Publicando raíz Merkle on-chain…',
      idEleccion: state.idEleccion,
      logs,
      stateToken: this.signStateToken(nextState),
      createdAt: state.createdAt,
    });
  }

  private async runPhasePublicarMerkle(
    state: DemoComicioStatePayload,
    logs: string[],
  ): Promise<DemoComicioJobResponseDto> {
    this.appendStepLog(logs, 6, 'Publicando raíz Merkle on-chain…');
    const publishRes = await this.padronService.publicarMerkleOnChain(
      state.idEleccion,
    );
    logs.push(
      `✓ Raíz Merkle publicada (tx=${publishRes.txHash}, bloque=${publishRes.blockNumber})`,
    );

    const nextState: DemoComicioStatePayload = {
      ...state,
      exp: Date.now() + STATE_TOKEN_TTL_MS,
      nextPhase: 'abrir',
    };
    return this.buildJobResponse({
      jobId: state.jobId,
      status: 'RUNNING',
      stepIndex: 6,
      stepLabel: 'Abriendo comicio para votación…',
      idEleccion: state.idEleccion,
      logs,
      stateToken: this.signStateToken(nextState),
      createdAt: state.createdAt,
    });
  }

  private async runPhaseAbrir(
    state: DemoComicioStatePayload,
    auditContext: PadronAuditContext,
    logs: string[],
  ): Promise<DemoComicioJobResponseDto> {
    this.appendStepLog(logs, 7, 'Abriendo comicio para votación…');
    const abrirRes = await this.aperturaComicioService.abrirManual(
      state.idEleccion,
      auditContext.actorId,
      auditContext.ipOrigen,
    );
    logs.push(`✓ Comicio abierto (${abrirRes.estado})`);

    const nextState: DemoComicioStatePayload = {
      ...state,
      exp: Date.now() + STATE_TOKEN_TTL_MS,
      nextPhase: 'preparar_votos',
    };
    return this.buildJobResponse({
      jobId: state.jobId,
      status: 'RUNNING',
      stepIndex: 7,
      stepLabel: 'Reconstruyendo árbol Merkle y aplicando excepciones…',
      idEleccion: state.idEleccion,
      logs,
      stateToken: this.signStateToken(nextState),
      createdAt: state.createdAt,
    });
  }

  private async runPhasePrepararVotos(
    state: DemoComicioStatePayload,
    logs: string[],
    onEnterStep9: () => void,
  ): Promise<DemoComicioJobResponseDto> {
    const idEleccion = state.idEleccion;
    this.appendStepLog(
      logs,
      8,
      'Reconstruyendo árbol Merkle y aplicando excepciones…',
    );
    const localTree = await this.loadLocalMerkleTree(idEleccion);
    if (localTree.root.toLowerCase() !== state.merkleRoot.toLowerCase()) {
      throw new Error(
        `La raíz Merkle reconstruida (${localTree.root}) no coincide con la del backend (${state.merkleRoot}).`,
      );
    }

    const {
      selected: selectedVoters,
      remaining: remainingVoters,
      protectedLeaves,
    } = selectLeavesForDemoVoting(
      localTree.sortedLeaves,
      new Set(state.excludedLeafHashes),
      state.cantidadVotos,
    );
    logs.push(
      `✓ ${localTree.sortedLeaves.length} hojas verificadas | emitirá=${selectedVoters.length} votos | libres=${remainingVoters.length} | excepciones encontradas=${protectedLeaves.length}/${state.excepcionesSolicitadas}`,
    );

    onEnterStep9();
    this.appendStepLog(
      logs,
      9,
      'Validando contratos on-chain, firma institucional y saldo relayer…',
    );

    const { listasCreadas, allCandidatos } =
      await this.loadListasCreadas(idEleccion);
    const {
      ballot: ballotAddress,
      voteRegistry: voteRegistryAddress,
      auditView: auditViewAddress,
    } = await this.blockchainService.resolveElectionContracts(idEleccion);
    const chainId = this.blockchainService.getChainId();
    const votoNuloConfig =
      await this.configuracionComicioService.obtenerConfiguracionVotoNulo(
        idEleccion,
      );
    const permitirVotoNulo = votoNuloConfig.permitirVotoNulo;

    const { relayerKey, validatorKey } = this.resolveSigningKeys();
    const rpcUrls = this.rpcProviderFactory.getUrls();
    if (rpcUrls.length === 0) {
      throw new ServiceUnavailableException(
        'No hay RPC configurado en el servidor (SEPOLIA_RPC_URL).',
      );
    }
    const provider = this.rpcProviderFactory.create();
    const network = await provider.getNetwork();
    if (Number(network.chainId) !== chainId) {
      throw new Error(
        `ChainId del RPC (${network.chainId}) no coincide con el configurado (${chainId}).`,
      );
    }

    const relayerWallet = new Wallet(relayerKey, provider);
    const validatorWallet = new Wallet(validatorKey);
    const ballotContract = new Contract(
      ballotAddress,
      BALLOT_DEMO_ABI,
      relayerWallet,
    ) as unknown as BallotCastVoteContract;

    const validatorRole = await ballotContract.VALIDATOR_ROLE();
    const isValidator = await ballotContract.hasRole(
      validatorRole,
      validatorWallet.address,
    );
    if (!isValidator) {
      throw new ServiceUnavailableException(
        `La wallet validadora ${validatorWallet.address} no tiene VALIDATOR_ROLE en BallotContract (${ballotAddress}).`,
      );
    }

    const sampleChoice = pickBallotChoice(listasCreadas, permitirVotoNulo);
    const sampleSelection = buildSelectionPayloadAndCandidateIds(sampleChoice);
    const sampleProof = localTree.getProofForIndex(
      selectedVoters[0].indiceHoja,
    );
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
    const gasPrice = feeData.maxFeePerGas ?? feeData.gasPrice ?? 1_000_000_000n;
    const requiredWei = gasLimit * gasPrice * BigInt(selectedVoters.length);
    const relayerBalance = await provider.getBalance(relayerWallet.address);
    if (relayerBalance < requiredWei) {
      throw new ServiceUnavailableException(
        `Saldo insuficiente en relayer ${relayerWallet.address} para ${selectedVoters.length} votos.`,
      );
    }
    logs.push(
      `✓ Contratos listos (Ballot=${ballotAddress} | chainId=${chainId} | gasLimit=${gasLimit.toString()})`,
    );

    const expectedByListId: Record<string, number> = {};
    for (const lista of listasCreadas) {
      expectedByListId[String(lista.idLista)] = 0;
    }
    const expectedByCandidateId: Record<string, number> = {};
    for (const cand of allCandidatos) {
      expectedByCandidateId[String(cand.idCandidato)] = 0;
    }

    const nextState: DemoComicioStatePayload = {
      ...state,
      exp: Date.now() + STATE_TOKEN_TTL_MS,
      nextPhase: 'emitir_votos',
      excepcionesEnPadron: protectedLeaves.length,
      ballotAddress,
      voteRegistryAddress,
      auditViewAddress: auditViewAddress ?? null,
      gasLimit: gasLimit.toString(),
      permitirVotoNulo,
      selectedLeafIndices: selectedVoters.map((v) => v.indiceHoja),
      protectedLeafIndices: protectedLeaves.map((v) => v.indiceHoja),
      sampleUnvotedLeafIndex:
        remainingVoters.length > 0 && protectedLeaves.length === 0
          ? remainingVoters[0].indiceHoja
          : null,
      votantesLibres: remainingVoters.length,
      votesCastCount: 0,
      expectedByListId,
      expectedByCandidateId,
      expectedBlank: 0,
      expectedNull: 0,
      sampleCastRecords: [],
    };

    return this.buildJobResponse({
      jobId: state.jobId,
      status: 'RUNNING',
      stepIndex: 9,
      stepLabel: `Emitiendo ${selectedVoters.length} votos on-chain (0/${selectedVoters.length})…`,
      idEleccion,
      logs,
      stateToken: this.signStateToken(nextState),
      createdAt: state.createdAt,
    });
  }

  private async runPhaseEmitirVotos(
    state: DemoComicioStatePayload,
    logs: string[],
  ): Promise<DemoComicioJobResponseDto> {
    if (
      !state.selectedLeafIndices ||
      !state.ballotAddress ||
      !state.gasLimit ||
      state.votesCastCount === undefined ||
      !state.expectedByListId ||
      !state.expectedByCandidateId
    ) {
      throw new BadRequestException(
        'El stateToken no contiene los datos de votación requeridos.',
      );
    }

    const idEleccion = state.idEleccion;
    const totalSelected = state.selectedLeafIndices.length;
    const votesCastBefore = state.votesCastCount;
    if (votesCastBefore === 0) {
      this.appendStepLog(
        logs,
        10,
        `Emitiendo ${totalSelected} votos on-chain…`,
      );
    }

    const rpcUrls = this.rpcProviderFactory.getUrls();
    if (rpcUrls.length === 0) {
      throw new ServiceUnavailableException(
        'No hay RPC configurado en el servidor (SEPOLIA_RPC_URL).',
      );
    }
    const { relayerKey, validatorKey } = this.resolveSigningKeys();
    const chainId = this.blockchainService.getChainId();
    const batchSize = resolveDefaultBatchSize(rpcUrls[0], chainId);
    const batchIndices = state.selectedLeafIndices.slice(
      votesCastBefore,
      votesCastBefore + batchSize,
    );

    if (batchIndices.length === 0) {
      const nextState: DemoComicioStatePayload = {
        ...state,
        exp: Date.now() + STATE_TOKEN_TTL_MS,
        nextPhase: 'verificar',
      };
      return this.buildJobResponse({
        jobId: state.jobId,
        status: 'RUNNING',
        stepIndex: 10,
        stepLabel:
          'Verificando cómputo on-chain, recibos y escrutinio público…',
        idEleccion,
        logs,
        stateToken: this.signStateToken(nextState),
        createdAt: state.createdAt,
      });
    }

    const [localTree, { listasCreadas }] = await Promise.all([
      this.loadLocalMerkleTree(idEleccion),
      this.loadListasCreadas(idEleccion),
    ]);

    const provider = this.rpcProviderFactory.create();
    const relayerWallet = new Wallet(relayerKey, provider);
    const validatorWallet = new Wallet(validatorKey);
    const ballotContract = new Contract(
      state.ballotAddress,
      BALLOT_DEMO_ABI,
      relayerWallet,
    ) as unknown as BallotCastVoteContract;
    const gasLimit = BigInt(state.gasLimit);
    const permitirVotoNulo = state.permitirVotoNulo ?? false;

    const expectedByListId = { ...state.expectedByListId };
    const expectedByCandidateId = { ...state.expectedByCandidateId };
    let expectedBlank = state.expectedBlank ?? 0;
    let expectedNull = state.expectedNull ?? 0;

    const preparedBatch: Array<{
      voterLeaf: string;
      bundle: SignedVoteBundle;
    }> = [];

    for (const leafIndex of batchIndices) {
      const voter = localTree.sortedLeaves[leafIndex];
      if (!voter || voter.indiceHoja !== leafIndex) {
        throw new Error(
          `No se pudo resolver la hoja Merkle #${leafIndex} en el padrón.`,
        );
      }

      const choice = pickBallotChoice(listasCreadas, permitirVotoNulo);
      const { payload, candidateIds } =
        buildSelectionPayloadAndCandidateIds(choice);

      if (choice.tipo === 'BLANCO') {
        expectedBlank += 1;
      } else if (choice.tipo === 'NULO') {
        expectedNull += 1;
      } else {
        const listKey = String(choice.lista.idLista);
        expectedByListId[listKey] = (expectedByListId[listKey] ?? 0) + 1;
        for (const cand of choice.lista.candidatos) {
          const candKey = String(cand.idCandidato);
          expectedByCandidateId[candKey] =
            (expectedByCandidateId[candKey] ?? 0) + 1;
        }
      }

      const bundle = await buildSignedVoteBundle({
        idEleccion,
        chainId,
        ballotAddress: state.ballotAddress,
        voterLeaf: voter.voterLeaf,
        merkleProof: localTree.getProofForIndex(voter.indiceHoja),
        selection: payload,
        candidateIds,
        validatorWallet,
      });
      preparedBatch.push({ voterLeaf: voter.voterLeaf, bundle });
    }

    let nextNonce = await provider.getTransactionCount(
      relayerWallet.address,
      'pending',
    );
    const sent: Array<{
      voterLeaf: string;
      bundle: SignedVoteBundle;
      tx: ContractTransactionResponse;
    }> = [];

    for (const item of preparedBatch) {
      let tx: ContractTransactionResponse;
      try {
        tx = await this.sendCastWithRetry(ballotContract, item.bundle, {
          nonce: nextNonce,
          gasLimit,
        });
        nextNonce += 1;
      } catch {
        nextNonce = await provider.getTransactionCount(
          relayerWallet.address,
          'pending',
        );
        tx = await this.sendCastWithRetry(ballotContract, item.bundle, {
          nonce: nextNonce,
          gasLimit,
        });
        nextNonce += 1;
      }
      sent.push({ ...item, tx });
    }

    const batchNumber = Math.floor(votesCastBefore / batchSize) + 1;
    const totalBatches = Math.ceil(totalSelected / batchSize);
    const receipts = await Promise.all(sent.map((entry) => entry.tx.wait(1)));
    const samplePositions = new Set(selectSampleIndices(totalSelected, 10));
    const sampleCastRecords: DemoSampleCastRecord[] = [
      ...(state.sampleCastRecords ?? []),
    ];

    for (let idx = 0; idx < receipts.length; idx++) {
      const receipt = receipts[idx];
      const entry = sent[idx];
      if (!receipt || receipt.status !== 1) {
        throw new Error(
          `Transacción fallida en lote ${batchNumber} (tx=${entry.tx.hash})`,
        );
      }
      if (
        !this.hasValidSignedVoteCastEvent(
          ballotContract,
          receipt,
          idEleccion,
          entry.bundle.nullifier,
        )
      ) {
        throw new Error(
          `La tx ${receipt.hash} se minó sin evento SignedVoteCast válido.`,
        );
      }
      const globalIdx = votesCastBefore + idx;
      if (samplePositions.has(globalIdx)) {
        sampleCastRecords.push({
          voterLeaf: entry.voterLeaf,
          nullifier: entry.bundle.nullifier,
          txHash: receipt.hash,
        });
      }
    }

    const votesCastAfter = votesCastBefore + batchIndices.length;
    logs.push(
      `  Lote ${batchNumber}/${totalBatches} — ${votesCastAfter}/${totalSelected} votos confirmados`,
    );

    const hasMoreBatches = votesCastAfter < totalSelected;
    const nextState: DemoComicioStatePayload = {
      ...state,
      exp: Date.now() + STATE_TOKEN_TTL_MS,
      nextPhase: hasMoreBatches ? 'emitir_votos' : 'verificar',
      votesCastCount: votesCastAfter,
      expectedByListId,
      expectedByCandidateId,
      expectedBlank,
      expectedNull,
      sampleCastRecords,
    };

    return this.buildJobResponse({
      jobId: state.jobId,
      status: 'RUNNING',
      stepIndex: 10,
      stepLabel: hasMoreBatches
        ? `Emitiendo votos on-chain (${votesCastAfter}/${totalSelected})…`
        : 'Verificando cómputo on-chain, recibos y escrutinio público…',
      idEleccion,
      logs,
      stateToken: this.signStateToken(nextState),
      createdAt: state.createdAt,
    });
  }

  private async runPhaseVerificar(
    state: DemoComicioStatePayload,
    logs: string[],
  ): Promise<DemoComicioJobResponseDto> {
    if (
      !state.ballotAddress ||
      !state.voteRegistryAddress ||
      state.votesCastCount === undefined ||
      !state.expectedByListId ||
      !state.expectedByCandidateId
    ) {
      throw new BadRequestException(
        'El stateToken no contiene los datos de verificación requeridos.',
      );
    }

    const idEleccion = state.idEleccion;
    this.appendStepLog(
      logs,
      11,
      'Verificando cómputo on-chain, recibos y escrutinio público…',
    );

    const [eleccion, { listasCreadas, allCandidatos }, localTree] =
      await Promise.all([
        this.eleccionesService.obtenerPorId(idEleccion),
        this.loadListasCreadas(idEleccion),
        this.loadLocalMerkleTree(idEleccion),
      ]);

    const provider = this.rpcProviderFactory.create();
    const ballotContract = new Contract(
      state.ballotAddress,
      BALLOT_DEMO_ABI,
      provider,
    ) as unknown as BallotCastVoteContract;
    const voteRegistryContract = new Contract(
      state.voteRegistryAddress,
      VOTE_REGISTRY_DEMO_ABI,
      provider,
    ) as unknown as VoteRegistryDemoContract;

    const expectedTotal = state.votesCastCount;
    const expectedBlank = state.expectedBlank ?? 0;
    const expectedNull = state.expectedNull ?? 0;
    const [onChainTotal, onChainBlank, onChainNull] =
      await voteRegistryContract.getParticipationStats(idEleccion);

    if (
      Number(onChainTotal) !== expectedTotal ||
      Number(onChainBlank) !== expectedBlank ||
      Number(onChainNull) !== expectedNull
    ) {
      throw new Error(
        `Discrepancia en VoteRegistry.getParticipationStats: ` +
          `onChain=(${Number(onChainTotal)}, ${Number(onChainBlank)}, ${Number(onChainNull)}) vs ` +
          `esperado=(${expectedTotal}, ${expectedBlank}, ${expectedNull})`,
      );
    }

    const tallies = await Promise.all(
      allCandidatos.map(async (cand) => ({
        cand,
        onChainTally: Number(
          await voteRegistryContract.getTally(idEleccion, cand.idCandidato),
        ),
      })),
    );
    for (const { cand, onChainTally } of tallies) {
      const expectedTally =
        state.expectedByCandidateId[String(cand.idCandidato)] ?? 0;
      if (onChainTally !== expectedTally) {
        throw new Error(
          `Tally on-chain distinto para candidato #${cand.idCandidato}: onChain=${onChainTally}, esperado=${expectedTally}`,
        );
      }
    }

    const sampleRecords = state.sampleCastRecords ?? [];
    await Promise.all(
      sampleRecords.map(async (rec, idx) => {
        const [leafVoted, receiptIncluded] = await Promise.all([
          ballotContract.hasVoted(idEleccion, rec.voterLeaf),
          voteRegistryContract.verifyReceipt(rec.nullifier),
        ]);
        if (!leafVoted || !receiptIncluded) {
          throw new Error(
            `Verificación por muestra falló en voto #${idx}: hasVoted=${leafVoted}, verifyReceipt=${receiptIncluded}`,
          );
        }
      }),
    );

    const protectedIndices = state.protectedLeafIndices ?? [];
    for (const leafIdx of protectedIndices) {
      const leaf = localTree.sortedLeaves[leafIdx];
      if (!leaf) continue;
      const hasVoted = await ballotContract.hasVoted(
        idEleccion,
        leaf.voterLeaf,
      );
      if (hasVoted) {
        throw new Error(
          'Una hoja marcada como excepción figura como hasVoted=true.',
        );
      }
    }
    if (
      protectedIndices.length === 0 &&
      state.sampleUnvotedLeafIndex !== null &&
      state.sampleUnvotedLeafIndex !== undefined
    ) {
      const unvotedLeaf = localTree.sortedLeaves[state.sampleUnvotedLeafIndex];
      if (unvotedLeaf) {
        const unvoted = await ballotContract.hasVoted(
          idEleccion,
          unvotedLeaf.voterLeaf,
        );
        if (unvoted) {
          throw new Error(
            'Una hoja de la mitad restante figura como hasVoted=true.',
          );
        }
      }
    }

    const sampleTxHashes = sampleRecords.slice(0, 5).map((r) => r.txHash);
    let indexedCount = 0;
    for (const txHash of sampleTxHashes) {
      try {
        await this.transaccionBlockchainService.registrarVotoPublico(
          idEleccion,
          txHash,
        );
        indexedCount += 1;
      } catch {
        logs.push(
          `  ⚠ No se pudo indexar tx ${txHash} en historial público (se continúa)`,
        );
      }
    }

    for (const txHash of sampleTxHashes.slice(0, 3)) {
      const receiptVerification =
        await this.reciboService.verificarPorTxHash(txHash);
      if (
        receiptVerification.confirmado !== true ||
        Number(receiptVerification.idEleccion) !== idEleccion
      ) {
        throw new Error(`Verificación de recibo falló para tx ${txHash}`);
      }
    }

    this.escrutinioCacheService.delete(idEleccion);
    let resultadosOk = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const resultados = await this.escrutinioService.obtenerResultados(
        idEleccion,
        { forceRefresh: true },
      );
      if (
        Number(resultados.participacion.totalVotos) === expectedTotal &&
        Number(resultados.participacion.votosBlanco) === expectedBlank &&
        Number(resultados.participacion.votosNulo) === expectedNull
      ) {
        resultadosOk = true;
        break;
      }
      if (attempt < 3) {
        await sleep(1500);
      }
    }
    if (!resultadosOk) {
      throw new Error(
        'El servicio de escrutinio público aún no refleja los totales esperados.',
      );
    }

    logs.push(
      `✓ Cómputo verificado (${expectedTotal} votos) | ${indexedCount}/${sampleTxHashes.length} transacciones indexadas | recibos y escrutinio OK`,
    );

    const result: DemoComicioResultDto = {
      idEleccion,
      nombre: eleccion.nombre,
      tipoVotacion: eleccion.tipoVotacion,
      metodosAutenticacion: eleccion.metodosAutenticacion,
      fechaInicio: new Date(eleccion.fechaInicio).toISOString(),
      fechaFin: new Date(eleccion.fechaFin).toISOString(),
      totalPadron: state.totalPadron,
      votosEmitidos: expectedTotal,
      votantesLibres:
        state.votantesLibres ?? Math.max(0, state.totalPadron - expectedTotal),
      excepcionesSolicitadas: state.excepcionesSolicitadas,
      excepcionesEnPadron: state.excepcionesEnPadron,
      merkleRoot: state.merkleRoot,
      ballotAddress: state.ballotAddress,
      voteRegistryAddress: state.voteRegistryAddress,
      auditViewAddress: state.auditViewAddress ?? null,
      resultadosPorLista: listasCreadas.map((lista) => ({
        idLista: lista.idLista,
        sigla: lista.sigla,
        nombre: lista.nombre,
        color: lista.color,
        votos: state.expectedByListId?.[String(lista.idLista)] ?? 0,
      })),
      votosBlanco: expectedBlank,
      votosNulo: expectedNull,
      txHashesEjemplo: sampleTxHashes.slice(0, 3),
    };

    return this.buildJobResponse({
      jobId: state.jobId,
      status: 'COMPLETED',
      stepIndex: TOTAL_STEPS,
      stepLabel: 'Comicio de prueba creado y verificado.',
      idEleccion,
      logs,
      result,
      stateToken: null,
      createdAt: state.createdAt,
    });
  }

  private async loadLocalMerkleTree(
    idEleccion: number,
  ): Promise<LocalMerkleTree> {
    const hashesHoja: string[] = [];
    let page = 1;
    const pageLimit = 200;
    while (true) {
      const votantesRes = await this.padronService.listarVotantes(
        idEleccion,
        page,
        pageLimit,
      );
      for (const item of votantesRes.items) {
        hashesHoja.push(item.hashHoja);
      }
      if (
        votantesRes.items.length === 0 ||
        hashesHoja.length >= votantesRes.total
      ) {
        break;
      }
      page += 1;
    }
    return buildLocalMerkleTreeFromHashes(hashesHoja);
  }

  private async loadListasCreadas(idEleccion: number): Promise<{
    listasCreadas: DemoListaCreada[];
    allCandidatos: DemoCandidatoCreado[];
  }> {
    const listas = await this.listaService.findAllByEleccion(idEleccion);
    const listasCreadas: DemoListaCreada[] = [];
    const allCandidatos: DemoCandidatoCreado[] = [];

    for (const lista of listas) {
      const spec = DEMO_LISTAS.find((item) => item.sigla === lista.sigla);
      const candidatos: DemoCandidatoCreado[] = (lista.candidatos ?? []).map(
        (cand) => {
          const info: DemoCandidatoCreado = {
            idCandidato: cand.idCandidato,
            idCategoria: cand.idCategoria,
            idLista: cand.idLista,
            nombre: cand.nombre,
            apellido: cand.apellido,
            rol: cand.categoriaNombre ?? '',
            siglaLista: lista.sigla,
          };
          allCandidatos.push(info);
          return info;
        },
      );
      listasCreadas.push({
        idLista: lista.idLista,
        nombre: lista.nombre,
        sigla: lista.sigla,
        color: lista.color ?? spec?.color ?? '#2563eb',
        peso: spec?.peso ?? 1,
        candidatos,
      });
    }

    return { listasCreadas, allCandidatos };
  }

  private validateAndPrepare(
    archivo: Express.Multer.File | undefined,
    dto: CrearComicioDemoDto,
    auditContext: PadronAuditContext,
  ): PreparedDemoExecution {
    if (!archivo || !archivo.buffer || archivo.size === 0) {
      throw new BadRequestException(
        'Debe adjuntar un archivo CSV o Excel de padrón no vacío.',
      );
    }
    if (!esArchivoPadronSoportado(archivo.originalname, archivo.mimetype)) {
      throw new BadRequestException(
        'El archivo debe tener formato CSV (.csv) o Excel (.xlsx, .xls).',
      );
    }
    validarMagicBytesPadron(
      archivo.buffer,
      archivo.originalname,
      archivo.mimetype,
    );
    const filas = extraerFilasIdentidad(
      archivo.buffer,
      archivo.originalname,
      archivo.mimetype,
      CriterioHashPadron.DNI,
    );
    if (filas.length === 0) {
      throw new BadRequestException(
        'El archivo no contiene registros válidos en la columna dni.',
      );
    }

    const rawDnis = this.parseDnisExcluidosInput(dto.dnisExcluidos);
    const normalizedDnis = normalizeExcludedDnis(rawDnis);
    // Ley 25.326: se hashea inmediatamente en memoria y no se conserva ningún DNI en claro.
    const excludedLeafHashes = computeExcludedLeafHashes(normalizedDnis);
    const excepcionesSolicitadas = normalizedDnis.length;

    const defaults = buildDefaultWindow(new Date());
    const fechaInicioStr = dto.fechaInicio?.trim()
      ? dto.fechaInicio.trim()
      : defaults.fechaInicio.toISOString();
    const fechaFinStr = dto.fechaFin?.trim()
      ? dto.fechaFin.trim()
      : defaults.fechaFin.toISOString();

    if (
      !isUtcIso8601DateTime(fechaInicioStr) ||
      !isUtcIso8601DateTime(fechaFinStr)
    ) {
      throw new CrearEleccionValidationException([
        {
          field: 'fechaInicio',
          message:
            'Las fechas de apertura y cierre deben ser ISO-8601 válidas.',
        },
      ]);
    }
    const ahora = new Date();
    const fechaInicio = new Date(fechaInicioStr);
    const fechaFin = new Date(fechaFinStr);
    if (fechaInicio <= ahora) {
      throw new CrearEleccionValidationException([
        {
          field: 'fechaInicio',
          message: 'La fecha de inicio debe ser posterior al momento actual.',
        },
      ]);
    }
    if (fechaFin <= fechaInicio) {
      throw new CrearEleccionValidationException([
        {
          field: 'fechaFin',
          message: 'La fecha de cierre debe ser posterior a la de inicio.',
        },
      ]);
    }

    const tipoRaw = (dto.tipoVotacion ?? TipoVotacion.POR_LISTA)
      .trim()
      .toUpperCase();
    const tipoVotacion =
      tipoRaw === (TipoVotacion.POR_LISTA as string)
        ? TipoVotacion.POR_LISTA
        : tipoRaw === (TipoVotacion.POR_CANDIDATO as string)
          ? TipoVotacion.POR_CANDIDATO
          : null;
    if (!tipoVotacion) {
      throw new BadRequestException(
        'tipoVotacion debe ser POR_LISTA o POR_CANDIDATO.',
      );
    }

    const metodosAutenticacion = this.parseMetodosAutenticacionInput(
      dto.metodosAutenticacion,
    );
    this.configuracionComicioService.assertMetodosAutenticacionValidos(
      metodosAutenticacion,
    );

    const nombre =
      sanitizePlainText(dto.nombre ?? '') || DEFAULT_NOMBRE_COMICIO;
    const descripcion =
      dto.descripcion !== undefined
        ? sanitizeOptionalPlainText(dto.descripcion)
        : DEFAULT_DESCRIPCION_COMICIO;
    const observacionLogin =
      dto.observacionLogin !== undefined
        ? sanitizeOptionalPlainText(dto.observacionLogin)
        : undefined;

    if (
      observacionLogin !== undefined &&
      observacionLogin.length > OBSERVACION_LOGIN_MAX_LENGTH
    ) {
      throw new BadRequestException(
        `observacionLogin no puede superar los ${OBSERVACION_LOGIN_MAX_LENGTH} caracteres.`,
      );
    }

    const cantidadVotos = this.parseOptionalPositiveInt(
      dto.cantidadVotos,
      'cantidadVotos',
    );

    const rpcUrls = this.rpcProviderFactory.getUrls();
    if (rpcUrls.length === 0) {
      throw new ServiceUnavailableException(
        'No hay RPC configurado en el servidor (SEPOLIA_RPC_URL).',
      );
    }
    const { relayerKey, validatorKey } = this.resolveSigningKeys();

    const bufferCopy = Buffer.from(archivo.buffer);
    const archivoPadron = this.createSyntheticMulterFile({
      buffer: bufferCopy,
      fieldname: 'file',
      originalname: archivo.originalname || 'padron-demo.csv',
      mimetype: archivo.mimetype || 'text/csv',
    });

    const eleccionDto: CrearEleccionDto = {
      nombre,
      descripcion,
      observacionLogin,
      fechaInicio: fechaInicioStr,
      fechaFin: fechaFinStr,
      tipoVotacion,
      metodosAutenticacion,
    };

    return {
      eleccionDto,
      archivoPadron,
      excludedLeafHashes,
      excepcionesSolicitadas,
      cantidadVotos,
      auditContext,
      relayerKey,
      validatorKey,
      rpcUrl: rpcUrls[0],
    };
  }

  private resolveStateTokenKey(): Buffer {
    const secretMaterial =
      this.configService.get<string>('DB_ENCRYPTION_KEY')?.trim() ??
      this.vaultService.getSecret('JWT_PRIVATE_KEY') ??
      this.configService.get<string>('JWT_SECRET')?.trim() ??
      this.resolveSigningKeys().relayerKey;

    return createHash('sha256')
      .update('demo-comicio-state-token:v1:')
      .update(secretMaterial)
      .digest();
  }

  private signStateToken(payload: DemoComicioStatePayload): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
      'base64url',
    );
    const sig = createHmac('sha256', this.resolveStateTokenKey())
      .update(encoded)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  private verifyStateToken(
    token: string,
    expectedActorId: string,
  ): DemoComicioStatePayload {
    const parts = token.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new BadRequestException(
        'El token de continuación de la demo tiene un formato inválido.',
      );
    }

    const [encoded, providedSig] = parts;
    const expectedSigBuf = createHmac('sha256', this.resolveStateTokenKey())
      .update(encoded)
      .digest();
    let providedSigBuf: Buffer;
    try {
      providedSigBuf = Buffer.from(providedSig, 'base64url');
    } catch {
      throw new BadRequestException(
        'El token de continuación de la demo no es válido.',
      );
    }

    if (
      expectedSigBuf.length !== providedSigBuf.length ||
      !timingSafeEqual(expectedSigBuf, providedSigBuf)
    ) {
      throw new BadRequestException(
        'La firma del token de continuación de la demo no es válida.',
      );
    }

    let parsed: unknown;
    try {
      const json = Buffer.from(encoded, 'base64url').toString('utf8');
      parsed = JSON.parse(json);
    } catch {
      throw new BadRequestException(
        'El contenido del token de continuación de la demo es inválido.',
      );
    }

    if (!parsed || typeof parsed !== 'object') {
      throw new BadRequestException(
        'El contenido del token de continuación de la demo es inválido.',
      );
    }

    const payload = parsed as DemoComicioStatePayload;
    if (
      payload.v !== 1 ||
      typeof payload.jobId !== 'string' ||
      typeof payload.actorId !== 'string' ||
      !Number.isInteger(payload.idEleccion) ||
      payload.idEleccion <= 0 ||
      typeof payload.exp !== 'number' ||
      !VALID_PHASES.has(payload.nextPhase)
    ) {
      throw new BadRequestException(
        'El token de continuación de la demo está corrupto o incompleto.',
      );
    }

    if (Date.now() > payload.exp) {
      throw new BadRequestException(
        'El token de continuación de la demo expiró. Iniciá una nueva ejecución.',
      );
    }

    if (payload.actorId !== expectedActorId) {
      throw new BadRequestException(
        'El token de continuación de la demo pertenece a otro usuario.',
      );
    }

    return payload;
  }

  private async sendCastWithRetry(
    ballotContract: BallotCastVoteContract,
    bundle: SignedVoteBundle,
    txParams: { nonce: number; gasLimit: bigint },
    maxAttempts = 3,
  ): Promise<ContractTransactionResponse> {
    let lastError: unknown;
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

  private hasValidSignedVoteCastEvent(
    ballotContract: BallotCastVoteContract,
    receipt: ContractTransactionReceipt,
    idEleccion: number,
    nullifier: string,
  ): boolean {
    return receipt.logs.some((rawLog) => {
      try {
        const parsed = ballotContract.interface.parseLog({
          topics: [...rawLog.topics],
          data: rawLog.data,
        });
        return (
          parsed?.name === 'SignedVoteCast' &&
          Number(parsed.args[0]) === idEleccion &&
          String(parsed.args[1]).toLowerCase() === nullifier.toLowerCase()
        );
      } catch {
        return false;
      }
    });
  }

  private resolveSigningKeys(): { relayerKey: string; validatorKey: string } {
    const relayerKey =
      this.vaultService.getSecret('RELAYER_PRIVATE_KEY') ??
      this.vaultService.getSecret('PRIVATE_KEY') ??
      this.configService.get<string>('RELAYER_PRIVATE_KEY')?.trim() ??
      this.configService.get<string>('PRIVATE_KEY')?.trim();

    const validatorKey =
      this.vaultService.getSecret('VALIDATOR_PRIVATE_KEY') ??
      this.vaultService.getSecret('PRIVATE_KEY') ??
      this.configService.get<string>('VALIDATOR_PRIVATE_KEY')?.trim() ??
      this.configService.get<string>('PRIVATE_KEY')?.trim();

    if (!relayerKey || !PRIVATE_KEY_REGEX.test(relayerKey)) {
      throw new ServiceUnavailableException(
        'Falta RELAYER_PRIVATE_KEY o PRIVATE_KEY válida para emitir los votos de prueba.',
      );
    }
    if (!validatorKey || !PRIVATE_KEY_REGEX.test(validatorKey)) {
      throw new ServiceUnavailableException(
        'Falta VALIDATOR_PRIVATE_KEY o PRIVATE_KEY válida para firmar la validación institucional.',
      );
    }

    try {
      new Wallet(relayerKey);
      new Wallet(validatorKey);
    } catch {
      throw new ServiceUnavailableException(
        'Las claves privadas de relayer o validador configuradas no son válidas.',
      );
    }

    return { relayerKey, validatorKey };
  }

  private parseMetodosAutenticacionInput(raw: unknown): MetodoAutenticacion[] {
    if (raw === undefined || raw === null || raw === '') {
      return [MetodoAutenticacion.SSO_INSTITUCIONAL];
    }

    let items: unknown[];
    if (Array.isArray(raw)) {
      items = raw;
    } else if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.startsWith('[')) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (!Array.isArray(parsed)) {
            throw new BadRequestException(
              'metodosAutenticacion debe ser un array válido.',
            );
          }
          items = parsed;
        } catch {
          throw new BadRequestException(
            'metodosAutenticacion debe ser un JSON array válido.',
          );
        }
      } else {
        items = trimmed
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean);
      }
    } else {
      throw new BadRequestException(
        'Formato inválido para metodosAutenticacion.',
      );
    }

    const validValues = new Set<string>(Object.values(MetodoAutenticacion));
    const result: MetodoAutenticacion[] = [];
    for (const item of items) {
      const normalized = String(item).trim().toUpperCase();
      if (!validValues.has(normalized)) {
        throw new BadRequestException(
          `Método de autenticación inválido: ${normalized}`,
        );
      }
      if (!result.includes(normalized as MetodoAutenticacion)) {
        result.push(normalized as MetodoAutenticacion);
      }
    }
    return result;
  }

  private parseDnisExcluidosInput(raw: unknown): string[] {
    if (raw === undefined || raw === null || raw === '') {
      return [];
    }
    if (Array.isArray(raw)) {
      return raw.map((item) => String(item ?? ''));
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) {
        return [];
      }
      if (trimmed.startsWith('[')) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (!Array.isArray(parsed)) {
            throw new BadRequestException(
              'dnisExcluidos debe ser un array de cadenas.',
            );
          }
          return parsed.map((item) => String(item ?? ''));
        } catch (err) {
          if (err instanceof BadRequestException) {
            throw err;
          }
          throw new BadRequestException(
            'dnisExcluidos debe ser un JSON array válido.',
          );
        }
      }
      return trimmed.split(/[,;\n]+/);
    }
    throw new BadRequestException('Formato inválido para dnisExcluidos.');
  }

  private parseOptionalPositiveInt(
    raw: unknown,
    fieldName: string,
  ): number | undefined {
    if (raw === undefined || raw === null || raw === '') {
      return undefined;
    }
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new BadRequestException(
        `${fieldName} debe ser un entero positivo.`,
      );
    }
    return parsed;
  }

  private createSyntheticMulterFile({
    buffer,
    fieldname,
    originalname,
    mimetype,
  }: {
    buffer: Buffer;
    fieldname: string;
    originalname: string;
    mimetype: string;
  }): Express.Multer.File {
    return {
      fieldname,
      originalname,
      encoding: '7bit',
      mimetype,
      size: buffer.length,
      buffer,
      destination: '',
      filename: originalname,
      path: '',
      stream: Readable.from(buffer),
    };
  }

  private appendStepLog(
    logs: string[],
    stepIndex: number,
    stepLabel: string,
  ): void {
    logs.push(`[${stepIndex}/${TOTAL_STEPS}] ${stepLabel}`);
  }

  private buildFailedResponse({
    jobId,
    stepIndex,
    idEleccion,
    logs,
    err,
    createdAt,
  }: {
    jobId: string;
    stepIndex: number;
    idEleccion: number | null;
    logs: string[];
    err: unknown;
    createdAt: string;
  }): DemoComicioJobResponseDto {
    const message =
      err instanceof Error ? err.message : 'Error inesperado en demo.';
    this.logger.error(
      `Job demo ${jobId} falló en paso ${stepIndex}: ${message}`,
    );
    return this.buildJobResponse({
      jobId,
      status: 'FAILED',
      stepIndex,
      stepLabel: 'La creación del comicio de prueba falló.',
      idEleccion,
      logs: [...logs, `ERROR: ${message}`],
      error: message,
      stateToken: null,
      createdAt,
    });
  }

  private buildJobResponse({
    jobId,
    status,
    stepIndex,
    stepLabel,
    idEleccion,
    logs,
    result = null,
    error = null,
    stateToken = null,
    createdAt,
  }: {
    jobId: string;
    status: DemoComicioJobStatus;
    stepIndex: number;
    stepLabel: string;
    idEleccion: number | null;
    logs: string[];
    result?: DemoComicioResultDto | null;
    error?: string | null;
    stateToken?: string | null;
    createdAt: string;
  }): DemoComicioJobResponseDto {
    return {
      jobId,
      status,
      stepIndex,
      totalSteps: TOTAL_STEPS,
      stepLabel,
      idEleccion,
      logs,
      result,
      error,
      stateToken,
      createdAt,
      updatedAt: new Date().toISOString(),
    };
  }
}
