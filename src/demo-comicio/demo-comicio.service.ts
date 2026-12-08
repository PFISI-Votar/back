import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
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
  type SignedVoteBundle,
} from '@/demo-comicio/demo-comicio.helpers';
import { CrearComicioDemoDto } from '@/demo-comicio/dto/crear-comicio-demo.dto';
import {
  DemoComicioJobResponseDto,
  DemoComicioJobStatus,
  DemoComicioResultDto,
} from '@/demo-comicio/dto/demo-comicio-job-response.dto';

const TOTAL_STEPS = 11;
const JOB_RETENTION_MS = 60 * 60 * 1000;
const PRIVATE_KEY_REGEX = /^0x[0-9a-fA-F]{64}$/;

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

interface DemoComicioJobState {
  jobId: string;
  status: DemoComicioJobStatus;
  stepIndex: number;
  totalSteps: number;
  stepLabel: string;
  idEleccion: number | null;
  logs: string[];
  result: DemoComicioResultDto | null;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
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

const sleep = (ms: number): Promise<void> =>
  new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

@Injectable()
export class DemoComicioService {
  private readonly logger = new Logger(DemoComicioService.name);
  private readonly jobs = new Map<string, DemoComicioJobState>();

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

  iniciarCreacionDemo(
    archivo: Express.Multer.File | undefined,
    dto: CrearComicioDemoDto,
    auditContext: PadronAuditContext,
  ): DemoComicioJobResponseDto {
    this.pruneExpiredJobs();
    const prepared = this.validateAndPrepare(archivo, dto, auditContext);

    const jobId = randomUUID();
    const now = new Date();
    const job: DemoComicioJobState = {
      jobId,
      status: 'PENDING',
      stepIndex: 0,
      totalSteps: TOTAL_STEPS,
      stepLabel: 'En cola para iniciar creación del comicio de prueba…',
      idEleccion: null,
      logs: [],
      result: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    };
    this.jobs.set(jobId, job);

    void this.runPipeline(job, prepared).catch((err: unknown) => {
      const message =
        err instanceof Error ? err.message : 'Error inesperado en demo.';
      this.markFailed(job, message);
    });

    return this.toJobResponse(job);
  }

  obtenerEstadoJob(jobId: string): DemoComicioJobResponseDto {
    this.pruneExpiredJobs();
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new NotFoundException(
        `No existe la ejecución demo solicitada (${jobId}).`,
      );
    }
    return this.toJobResponse(job);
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

  private async runPipeline(
    job: DemoComicioJobState,
    prepared: PreparedDemoExecution,
  ): Promise<void> {
    job.status = 'RUNNING';
    this.updateStep(job, 1, 'Creando comicio en borrador…');
    const eleccion = await this.eleccionesService.crearEleccion(
      prepared.eleccionDto,
    );
    const idEleccion = eleccion.idEleccion;
    job.idEleccion = idEleccion;
    this.appendLog(
      job,
      `✓ Comicio #${idEleccion} creado (${eleccion.tipoVotacion} | ${eleccion.metodosAutenticacion.join(', ')})`,
    );

    this.updateStep(job, 2, 'Creando categorías / cargos electorales…');
    const categoriaByRol = new Map<string, number>();
    for (const catSpec of DEMO_CATEGORIAS) {
      const cat = await this.categoriasService.crearCategoria(
        idEleccion,
        catSpec,
      );
      categoriaByRol.set(catSpec.nombre, cat.idCategoria);
    }
    this.appendLog(
      job,
      `✓ ${DEMO_CATEGORIAS.length} categorías creadas (${DEMO_CATEGORIAS.map((c) => c.nombre).join(', ')})`,
    );

    this.updateStep(
      job,
      3,
      'Cargando listas, candidatos e imágenes electorales…',
    );
    const listasCreadas: DemoListaCreada[] = [];
    const allCandidatos: DemoCandidatoCreado[] = [];

    for (const listaSpec of DEMO_LISTAS) {
      const lista = await this.listaService.create(idEleccion, {
        nombre: listaSpec.nombre,
        sigla: listaSpec.sigla,
        color: listaSpec.color,
      });
      const logoPng = await renderListLogoPng(listaSpec);
      await this.listaService.updateLogo(
        lista.idLista,
        this.createSyntheticMulterFile({
          buffer: logoPng,
          fieldname: 'logo',
          originalname: `logo-${listaSpec.sigla.toLowerCase()}.png`,
          mimetype: 'image/png',
        }),
      );

      const candidatosLista: DemoCandidatoCreado[] = [];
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
        const avatarPng = await renderCandidateAvatarPng(listaSpec, candSpec);
        await this.candidatoService.updateFoto(
          cand.idCandidato,
          this.createSyntheticMulterFile({
            buffer: avatarPng,
            fieldname: 'foto',
            originalname: `candidato-${cand.idCandidato}.png`,
            mimetype: 'image/png',
          }),
        );
        const info: DemoCandidatoCreado = {
          idCandidato: cand.idCandidato,
          idCategoria,
          idLista: lista.idLista,
          nombre: candSpec.nombre,
          apellido: candSpec.apellido,
          rol: candSpec.rol,
          siglaLista: listaSpec.sigla,
        };
        candidatosLista.push(info);
        allCandidatos.push(info);
      }

      listasCreadas.push({
        idLista: lista.idLista,
        nombre: listaSpec.nombre,
        sigla: listaSpec.sigla,
        color: listaSpec.color,
        peso: listaSpec.peso,
        candidatos: candidatosLista,
      });
    }
    this.appendLog(
      job,
      `✓ ${listasCreadas.length} listas y ${allCandidatos.length} candidatos cargados con imágenes`,
    );

    this.updateStep(
      job,
      4,
      'Importando padrón por DNI y generando árbol Merkle…',
    );
    const importRes = await this.padronService.importarPadron(
      idEleccion,
      prepared.archivoPadron,
      prepared.auditContext,
      CriterioHashPadron.DNI,
    );
    // Liberar buffer en memoria inmediatamente después de importar.
    prepared.archivoPadron.buffer = Buffer.alloc(0);

    const merkleRes = await this.padronService.obtenerMerkle(idEleccion);
    if (merkleRes.estado !== MerkleTreeEstado.GENERADO) {
      throw new Error(
        `Estado inesperado del árbol Merkle: ${merkleRes.estado}`,
      );
    }
    const merkleRoot = merkleRes.merkleRoot;
    const totalHojas = merkleRes.totalHojas;
    this.appendLog(
      job,
      `✓ Padrón importado: ${importRes.totalImportados} votantes (${importRes.totalOmitidos} omitidos) | root=${merkleRoot}`,
    );

    this.updateStep(
      job,
      5,
      'Oficializando comicio y desplegando contratos on-chain…',
    );
    const oficializarRes =
      await this.oficializacionService.oficializar(idEleccion);
    if (!oficializarRes.onChainDesplegado) {
      this.appendLog(job, '  Reintentando despliegue on-chain…');
      await this.oficializacionService.reintentarDespliegueOnChain(idEleccion);
    }
    this.appendLog(job, `✓ Comicio oficializado (${oficializarRes.estado})`);

    this.updateStep(job, 6, 'Publicando raíz Merkle on-chain…');
    const publishRes =
      await this.padronService.publicarMerkleOnChain(idEleccion);
    this.appendLog(
      job,
      `✓ Raíz Merkle publicada (tx=${publishRes.txHash}, bloque=${publishRes.blockNumber})`,
    );

    this.updateStep(job, 7, 'Abriendo comicio para votación…');
    const abrirRes = await this.aperturaComicioService.abrirManual(
      idEleccion,
      prepared.auditContext.actorId,
      prepared.auditContext.ipOrigen,
    );
    this.appendLog(job, `✓ Comicio abierto (${abrirRes.estado})`);

    this.updateStep(
      job,
      8,
      'Reconstruyendo árbol Merkle y aplicando excepciones…',
    );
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

    const localTree = buildLocalMerkleTreeFromHashes(hashesHoja);
    if (localTree.root.toLowerCase() !== merkleRoot.toLowerCase()) {
      throw new Error(
        `La raíz Merkle reconstruida (${localTree.root}) no coincide con la del backend (${merkleRoot}).`,
      );
    }

    const {
      selected: selectedVoters,
      remaining: remainingVoters,
      protectedLeaves,
    } = selectLeavesForDemoVoting(
      localTree.sortedLeaves,
      prepared.excludedLeafHashes,
      prepared.cantidadVotos,
    );
    this.appendLog(
      job,
      `✓ ${localTree.sortedLeaves.length} hojas verificadas | emitirá=${selectedVoters.length} votos | libres=${remainingVoters.length} | excepciones encontradas=${protectedLeaves.length}/${prepared.excepcionesSolicitadas}`,
    );

    this.updateStep(
      job,
      9,
      'Validando contratos on-chain, firma institucional y saldo relayer…',
    );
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

    const provider = this.rpcProviderFactory.create();
    const network = await provider.getNetwork();
    if (Number(network.chainId) !== chainId) {
      throw new Error(
        `ChainId del RPC (${network.chainId}) no coincide con el configurado (${chainId}).`,
      );
    }

    const relayerWallet = new Wallet(prepared.relayerKey, provider);
    const validatorWallet = new Wallet(prepared.validatorKey);
    const ballotContract = new Contract(
      ballotAddress,
      BALLOT_DEMO_ABI,
      relayerWallet,
    ) as unknown as BallotCastVoteContract;
    const voteRegistryContract = new Contract(
      voteRegistryAddress,
      VOTE_REGISTRY_DEMO_ABI,
      provider,
    ) as unknown as VoteRegistryDemoContract;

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
    this.appendLog(
      job,
      `✓ Contratos listos (Ballot=${ballotAddress} | chainId=${chainId} | gasLimit=${gasLimit.toString()})`,
    );

    this.updateStep(
      job,
      10,
      `Emitiendo ${selectedVoters.length} votos on-chain…`,
    );
    const expectedByCandidateId = new Map<number, number>(
      allCandidatos.map((c) => [c.idCandidato, 0]),
    );
    const expectedByListId = new Map<number, number>(
      listasCreadas.map((l) => [l.idLista, 0]),
    );
    let expectedBlank = 0;
    let expectedNull = 0;

    const preparedVotes: Array<{
      voterLeaf: string;
      bundle: SignedVoteBundle;
    }> = [];
    for (let i = 0; i < selectedVoters.length; i++) {
      const voter = selectedVoters[i];
      const choice =
        i === 0
          ? sampleChoice
          : pickBallotChoice(listasCreadas, permitirVotoNulo);
      const { payload, candidateIds } =
        i === 0
          ? sampleSelection
          : buildSelectionPayloadAndCandidateIds(choice);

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
      preparedVotes.push({ voterLeaf: voter.voterLeaf, bundle });
    }

    const batchSize = resolveDefaultBatchSize(prepared.rpcUrl, chainId);
    const totalBatches = Math.ceil(preparedVotes.length / batchSize);
    let nextNonce = await provider.getTransactionCount(
      relayerWallet.address,
      'pending',
    );
    const castRecords: Array<{
      voterLeaf: string;
      nullifier: string;
      txHash: string;
    }> = [];

    for (let b = 0; b < totalBatches; b++) {
      const slice = preparedVotes.slice(b * batchSize, (b + 1) * batchSize);
      const sent: Array<{
        voterLeaf: string;
        bundle: SignedVoteBundle;
        tx: ContractTransactionResponse;
      }> = [];

      for (const item of slice) {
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

      const receipts = await Promise.all(sent.map((entry) => entry.tx.wait(1)));
      for (let idx = 0; idx < receipts.length; idx++) {
        const receipt = receipts[idx];
        const entry = sent[idx];
        if (!receipt || receipt.status !== 1) {
          throw new Error(
            `Transacción fallida en lote ${b + 1} (tx=${entry.tx.hash})`,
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
        castRecords.push({
          voterLeaf: entry.voterLeaf,
          nullifier: entry.bundle.nullifier,
          txHash: receipt.hash,
        });
      }

      job.stepLabel = `Emitiendo votos on-chain (${castRecords.length}/${preparedVotes.length})…`;
      job.updatedAt = new Date();
      this.appendLog(
        job,
        `  Lote ${b + 1}/${totalBatches} — ${castRecords.length}/${preparedVotes.length} votos confirmados`,
      );
    }

    this.updateStep(
      job,
      11,
      'Verificando cómputo on-chain, recibos y escrutinio público…',
    );
    const expectedTotal = preparedVotes.length;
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

    for (const cand of allCandidatos) {
      const onChainTally = Number(
        await voteRegistryContract.getTally(idEleccion, cand.idCandidato),
      );
      const expectedTally = expectedByCandidateId.get(cand.idCandidato) ?? 0;
      if (onChainTally !== expectedTally) {
        throw new Error(
          `Tally on-chain distinto para candidato #${cand.idCandidato}: onChain=${onChainTally}, esperado=${expectedTally}`,
        );
      }
    }

    const sampleIndices = selectSampleIndices(castRecords.length, 10);
    for (const idx of sampleIndices) {
      const rec = castRecords[idx];
      const [leafVoted, receiptIncluded] = await Promise.all([
        ballotContract.hasVoted(idEleccion, rec.voterLeaf),
        voteRegistryContract.verifyReceipt(rec.nullifier),
      ]);
      if (!leafVoted || !receiptIncluded) {
        throw new Error(
          `Verificación por muestra falló en voto #${idx}: hasVoted=${leafVoted}, verifyReceipt=${receiptIncluded}`,
        );
      }
    }

    for (const leaf of protectedLeaves) {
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
    if (remainingVoters.length > 0 && protectedLeaves.length === 0) {
      const unvoted = await ballotContract.hasVoted(
        idEleccion,
        remainingVoters[0].voterLeaf,
      );
      if (unvoted) {
        throw new Error(
          'Una hoja de la mitad restante figura como hasVoted=true.',
        );
      }
    }

    const sampleTxHashes = sampleIndices
      .slice(0, 5)
      .map((idx) => castRecords[idx].txHash);

    let indexedCount = 0;
    for (const txHash of sampleTxHashes) {
      try {
        await this.transaccionBlockchainService.registrarVotoPublico(
          idEleccion,
          txHash,
        );
        indexedCount += 1;
      } catch {
        this.appendLog(
          job,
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

    this.appendLog(
      job,
      `✓ Cómputo verificado (${expectedTotal} votos) | ${indexedCount}/${sampleTxHashes.length} transacciones indexadas | recibos y escrutinio OK`,
    );

    const result: DemoComicioResultDto = {
      idEleccion,
      nombre: eleccion.nombre,
      tipoVotacion: eleccion.tipoVotacion,
      metodosAutenticacion: eleccion.metodosAutenticacion,
      fechaInicio: new Date(eleccion.fechaInicio).toISOString(),
      fechaFin: new Date(eleccion.fechaFin).toISOString(),
      totalPadron: totalHojas,
      votosEmitidos: expectedTotal,
      votantesLibres: remainingVoters.length,
      excepcionesSolicitadas: prepared.excepcionesSolicitadas,
      excepcionesEnPadron: protectedLeaves.length,
      merkleRoot,
      ballotAddress,
      voteRegistryAddress,
      auditViewAddress: auditViewAddress ?? null,
      resultadosPorLista: listasCreadas.map((lista) => ({
        idLista: lista.idLista,
        sigla: lista.sigla,
        nombre: lista.nombre,
        color: lista.color,
        votos: expectedByListId.get(lista.idLista) ?? 0,
      })),
      votosBlanco: expectedBlank,
      votosNulo: expectedNull,
      txHashesEjemplo: sampleTxHashes.slice(0, 3),
    };

    job.status = 'COMPLETED';
    job.stepIndex = TOTAL_STEPS;
    job.stepLabel = 'Comicio de prueba creado y verificado.';
    job.result = result;
    job.updatedAt = new Date();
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

  private updateStep(
    job: DemoComicioJobState,
    stepIndex: number,
    stepLabel: string,
  ): void {
    job.stepIndex = stepIndex;
    job.stepLabel = stepLabel;
    job.updatedAt = new Date();
    this.appendLog(job, `[${stepIndex}/${job.totalSteps}] ${stepLabel}`);
  }

  private appendLog(job: DemoComicioJobState, message: string): void {
    job.logs.push(message);
    job.updatedAt = new Date();
  }

  private markFailed(job: DemoComicioJobState, message: string): void {
    job.status = 'FAILED';
    job.error = message;
    job.stepLabel = 'La creación del comicio de prueba falló.';
    job.updatedAt = new Date();
    this.appendLog(job, `ERROR: ${message}`);
    this.logger.error(`Job demo ${job.jobId} falló: ${message}`);
  }

  private pruneExpiredJobs(): void {
    const cutoff = Date.now() - JOB_RETENTION_MS;
    for (const [jobId, job] of this.jobs.entries()) {
      if (
        (job.status === 'COMPLETED' || job.status === 'FAILED') &&
        job.updatedAt.getTime() < cutoff
      ) {
        this.jobs.delete(jobId);
      }
    }
  }

  private toJobResponse(job: DemoComicioJobState): DemoComicioJobResponseDto {
    return {
      jobId: job.jobId,
      status: job.status,
      stepIndex: job.stepIndex,
      totalSteps: job.totalSteps,
      stepLabel: job.stepLabel,
      idEleccion: job.idEleccion,
      logs: [...job.logs],
      result: job.result,
      error: job.error,
      createdAt: job.createdAt.toISOString(),
      updatedAt: job.updatedAt.toISOString(),
    };
  }
}
