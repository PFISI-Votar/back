import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BlockchainService } from '@/blockchain/blockchain.service';
import { RpcProviderFactory } from '@/blockchain/rpc/rpc-provider.factory';
import { TransaccionBlockchainService } from '@/blockchain/services/transaccion-blockchain.service';
import { CategoriasService } from '@/categoria/categoria.service';
import {
  DEMO_CATEGORIAS,
  DEMO_LISTAS,
  buildLocalMerkleTreeFromHashes,
} from '@/demo-comicio/demo-comicio.helpers';
import { DemoComicioService } from '@/demo-comicio/demo-comicio.service';
import { ConfiguracionComicioService } from '@/eleccion/configuracion-comicio/services/configuracion-comicio.service';
import { MetodoAutenticacion } from '@/eleccion/configuracion-comicio/enums/metodo-autenticacion.enum';
import { CandidatoService } from '@/eleccion/candidato/services/candidato.service';
import { ListaService } from '@/eleccion/lista/services/lista.service';
import { OficializacionService } from '@/eleccion/lista/services/oficializacion.service';
import { AperturaComicioService } from '@/eleccion/services/apertura-comicio.service';
import { EleccionesService } from '@/eleccion/services/eleccion.service';
import { EscrutinioCacheService } from '@/escrutinio/services/escrutinio-cache.service';
import { EscrutinioService } from '@/escrutinio/services/escrutinio.service';
import { CriterioHashPadron } from '@/padron/enums/criterio-hash-padron.enum';
import { MerkleTreeEstado } from '@/padron/enums/merkle-tree-estado.enum';
import { PadronService } from '@/padron/padron.service';
import { hashVotante } from '@/padron/utils/keccak.util';
import { VaultService } from '@/vault/vault.service';
import { ReciboService } from '@/voto/services/recibo.service';

const SAMPLE_KEY = `0x${'11'.repeat(32)}`;

function buildCsvFile(csv: string): Express.Multer.File {
  const buffer = Buffer.from(csv, 'utf8');
  return {
    fieldname: 'file',
    originalname: 'padron.csv',
    encoding: '7bit',
    mimetype: 'text/csv',
    size: buffer.length,
    buffer,
    destination: '',
    filename: 'padron.csv',
    path: '',
    stream: undefined as never,
  };
}

function createServiceHarness() {
  const hashes = ['30111222', '30222333'].map((dni) =>
    hashVotante(dni, undefined, CriterioHashPadron.DNI),
  );
  const tree = buildLocalMerkleTreeFromHashes(hashes);

  const mockEleccionesService = {
    crearEleccion: jest.fn().mockResolvedValue({
      idEleccion: 99,
      nombre: 'Comicio Demo Test',
      tipoVotacion: 'POR_LISTA',
      metodosAutenticacion: [MetodoAutenticacion.SSO_INSTITUCIONAL],
      fechaInicio: new Date('2026-12-20T12:00:00.000Z'),
      fechaFin: new Date('2026-12-22T12:00:00.000Z'),
    }),
  };

  let catSeq = 1;
  const mockCategoriasService = {
    crearCategoria: jest
      .fn()
      .mockImplementation((_id: number, spec: { nombre: string }) =>
        Promise.resolve({
          idCategoria: catSeq++,
          nombre: spec.nombre,
        }),
      ),
    listarCategorias: jest.fn().mockResolvedValue(
      DEMO_CATEGORIAS.map((c, idx) => ({
        idCategoria: idx + 1,
        nombre: c.nombre,
      })),
    ),
  };

  let listaSeq = 10;
  const mockListaService = {
    create: jest
      .fn()
      .mockImplementation(
        (_id: number, dto: { nombre: string; sigla: string; color: string }) =>
          Promise.resolve({
            idLista: listaSeq++,
            nombre: dto.nombre,
            sigla: dto.sigla,
            color: dto.color,
          }),
      ),
    updateLogo: jest.fn().mockResolvedValue({}),
  };

  let candSeq = 100;
  const mockCandidatoService = {
    create: jest
      .fn()
      .mockImplementation(
        (
          _idLista: number,
          dto: { nombre: string; apellido: string; idCategoria: number },
        ) =>
          Promise.resolve({
            idCandidato: candSeq++,
            nombre: dto.nombre,
            apellido: dto.apellido,
            idCategoria: dto.idCategoria,
          }),
      ),
    updateFoto: jest.fn().mockResolvedValue({}),
  };

  const mockOficializacionService = {
    oficializar: jest.fn().mockResolvedValue({
      idEleccion: 99,
      estado: 'CONFIGURADA',
      onChainDesplegado: true,
    }),
    reintentarDespliegueOnChain: jest.fn().mockResolvedValue({}),
  };

  const mockPadronService = {
    importarPadron: jest.fn().mockResolvedValue({
      totalImportados: 2,
      totalOmitidos: 0,
    }),
    obtenerMerkle: jest.fn().mockResolvedValue({
      estado: MerkleTreeEstado.GENERADO,
      merkleRoot: tree.root,
      totalHojas: 2,
    }),
    publicarMerkleOnChain: jest.fn().mockResolvedValue({
      txHash: '0xmerkle',
      blockNumber: 123,
    }),
  };

  const mockAperturaComicioService = {
    abrirManual: jest.fn().mockResolvedValue({
      idEleccion: 99,
      estado: 'ABIERTA',
    }),
  };

  const mockRpcProviderFactory = {
    getUrls: jest.fn().mockReturnValue(['http://127.0.0.1:8545']),
    create: jest.fn(),
  };

  const mockVaultService = {
    getSecret: jest.fn().mockReturnValue(SAMPLE_KEY),
  };
  const mockConfigService = {
    get: jest.fn().mockReturnValue(SAMPLE_KEY),
  };

  const configComicioService = new ConfiguracionComicioService(
    {} as never,
    {} as never,
    {} as never,
  );

  const makeInstance = () =>
    new DemoComicioService(
      mockEleccionesService as unknown as EleccionesService,
      mockCategoriasService as unknown as CategoriasService,
      mockListaService as unknown as ListaService,
      mockCandidatoService as unknown as CandidatoService,
      mockOficializacionService as unknown as OficializacionService,
      mockPadronService as unknown as PadronService,
      mockAperturaComicioService as unknown as AperturaComicioService,
      configComicioService,
      {} as BlockchainService,
      {} as TransaccionBlockchainService,
      mockRpcProviderFactory as unknown as RpcProviderFactory,
      {} as ReciboService,
      {} as EscrutinioService,
      {} as EscrutinioCacheService,
      mockVaultService as unknown as VaultService,
      mockConfigService as unknown as ConfigService,
    );

  return {
    service: makeInstance(),
    makeInstance,
    mockRpcProviderFactory,
    mockVaultService,
    mockConfigService,
    mockPadronService,
    mockOficializacionService,
    mockAperturaComicioService,
  };
}

describe('DemoComicioService', () => {
  it('rechaza si falta el archivo del padrón', async () => {
    const { service } = createServiceHarness();
    await expect(
      service.iniciarCreacionDemo(undefined, {}, { actorId: 'admin' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rechaza si el CSV no tiene columna dni', async () => {
    const { service } = createServiceHarness();
    const file = buildCsvFile('email\nana@utn.edu.ar\n');
    await expect(
      service.iniciarCreacionDemo(file, {}, { actorId: 'admin' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rechaza DNIs inválidos en excepciones', async () => {
    const { service } = createServiceHarness();
    const file = buildCsvFile('dni,email\n30111222,ana@utn.edu.ar\n');
    await expect(
      service.iniciarCreacionDemo(
        file,
        { dnisExcluidos: JSON.stringify(['invalido']) },
        { actorId: 'admin' },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rechaza con 503 si falta RPC o claves de firma', async () => {
    const {
      service,
      mockRpcProviderFactory,
      mockVaultService,
      mockConfigService,
    } = createServiceHarness();
    const file = buildCsvFile('dni,email\n30111222,ana@utn.edu.ar\n');
    mockRpcProviderFactory.getUrls.mockReturnValue([]);
    await expect(
      service.iniciarCreacionDemo(file, {}, { actorId: 'admin' }),
    ).rejects.toThrow(ServiceUnavailableException);

    mockRpcProviderFactory.getUrls.mockReturnValue(['http://127.0.0.1:8545']);
    mockVaultService.getSecret.mockReturnValue(undefined);
    mockConfigService.get.mockReturnValue(undefined);
    await expect(
      service.iniciarCreacionDemo(file, {}, { actorId: 'admin' }),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('inicia pasos 1-3 con stateToken firmado y sin DNIs en claro', async () => {
    const { service } = createServiceHarness();
    const file = buildCsvFile(
      'dni,email\n30111222,ana@utn.edu.ar\n30222333,bruno@utn.edu.ar\n',
    );
    const res = await service.iniciarCreacionDemo(
      file,
      {
        nombre: 'Comicio Demo Test',
        metodosAutenticacion: JSON.stringify([
          MetodoAutenticacion.SSO_INSTITUCIONAL,
        ]),
        dnisExcluidos: JSON.stringify(['30111222']),
      },
      { actorId: 'admin', ipOrigen: '127.0.0.1' },
    );

    expect(res.jobId).toBeDefined();
    expect(res.idEleccion).toBe(99);
    expect(res.stepIndex).toBe(3);
    expect(res.totalSteps).toBe(11);
    expect(res.status).toBe('RUNNING');
    expect(res.stateToken).toEqual(expect.any(String));
    expect(JSON.stringify(res)).not.toContain('30111222');

    const [encodedPayload] = res.stateToken!.split('.');
    const decoded = Buffer.from(encodedPayload, 'base64url').toString('utf8');
    expect(decoded).not.toContain('30111222');
  });

  it('continúa la ejecución en otra instancia stateless hasta abrir el comicio', async () => {
    const {
      service,
      makeInstance,
      mockOficializacionService,
      mockPadronService,
      mockAperturaComicioService,
    } = createServiceHarness();
    const file = buildCsvFile(
      'dni,email\n30111222,ana@utn.edu.ar\n30222333,bruno@utn.edu.ar\n',
    );

    let state = await service.iniciarCreacionDemo(
      file,
      { nombre: 'Comicio Demo Stateless' },
      { actorId: 'admin', ipOrigen: '127.0.0.1' },
    );

    // 4 listas + oficializar + publicar_merkle + abrir = 7 avances usando nuevas instancias
    for (let i = 0; i < DEMO_LISTAS.length; i++) {
      const freshInstance = makeInstance();
      state = await freshInstance.avanzarCreacionDemo(state.stateToken!, {
        actorId: 'admin',
        ipOrigen: '127.0.0.1',
      });
      expect(state.status).toBe('RUNNING');
      expect(state.stepIndex).toBe(4);
      expect(state.stateToken).toBeTruthy();
    }

    state = await makeInstance().avanzarCreacionDemo(state.stateToken!, {
      actorId: 'admin',
    });
    expect(mockOficializacionService.oficializar).toHaveBeenCalledWith(99);
    expect(state.stepIndex).toBe(5);

    state = await makeInstance().avanzarCreacionDemo(state.stateToken!, {
      actorId: 'admin',
    });
    expect(mockPadronService.publicarMerkleOnChain).toHaveBeenCalledWith(99);
    expect(state.stepIndex).toBe(6);

    state = await makeInstance().avanzarCreacionDemo(state.stateToken!, {
      actorId: 'admin',
    });
    expect(mockAperturaComicioService.abrirManual).toHaveBeenCalledWith(
      99,
      'admin',
      undefined,
    );
    expect(state.stepIndex).toBe(7);
  });

  it('rechaza tokens alterados, malformados o de otro actor', async () => {
    const { service } = createServiceHarness();
    const file = buildCsvFile(
      'dni,email\n30111222,ana@utn.edu.ar\n30222333,bruno@utn.edu.ar\n',
    );
    const started = await service.iniciarCreacionDemo(
      file,
      {},
      { actorId: 'admin' },
    );
    const token = started.stateToken!;
    const [encoded, sig] = token.split('.');
    const tamperedSig = `${sig.slice(0, -1)}${sig.endsWith('a') ? 'b' : 'a'}`;

    await expect(
      service.avanzarCreacionDemo(`${encoded}.${tamperedSig}`, {
        actorId: 'admin',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.avanzarCreacionDemo('invalido', { actorId: 'admin' }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.avanzarCreacionDemo(token, { actorId: 'otro-admin' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('devuelve status FAILED sin stateToken si falla un paso en avanzarCreacionDemo', async () => {
    const { service, mockOficializacionService } = createServiceHarness();
    mockOficializacionService.oficializar.mockRejectedValue(
      new Error('Falla RPC simulada'),
    );

    const file = buildCsvFile(
      'dni,email\n30111222,ana@utn.edu.ar\n30222333,bruno@utn.edu.ar\n',
    );
    let state = await service.iniciarCreacionDemo(
      file,
      {},
      { actorId: 'admin' },
    );
    for (let i = 0; i < DEMO_LISTAS.length; i++) {
      state = await service.avanzarCreacionDemo(state.stateToken!, {
        actorId: 'admin',
      });
    }

    const failed = await service.avanzarCreacionDemo(state.stateToken!, {
      actorId: 'admin',
    });
    expect(failed.status).toBe('FAILED');
    expect(failed.stateToken).toBeNull();
    expect(failed.error).toBe('Falla RPC simulada');
    expect(failed.logs.join('\n')).toContain('ERROR: Falla RPC simulada');
  });
});
