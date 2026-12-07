import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BlockchainService } from '@/blockchain/blockchain.service';
import { RpcProviderFactory } from '@/blockchain/rpc/rpc-provider.factory';
import { TransaccionBlockchainService } from '@/blockchain/services/transaccion-blockchain.service';
import { CategoriasService } from '@/categoria/categoria.service';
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
import { PadronService } from '@/padron/padron.service';
import { VaultService } from '@/vault/vault.service';
import { ReciboService } from '@/voto/services/recibo.service';

const SAMPLE_KEY =
  '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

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

describe('DemoComicioService', () => {
  let service: DemoComicioService;
  let mockRpcProviderFactory: { getUrls: jest.Mock; create: jest.Mock };
  let mockVaultService: { getSecret: jest.Mock };
  let mockConfigService: { get: jest.Mock };
  let mockEleccionesService: { crearEleccion: jest.Mock };

  beforeEach(() => {
    mockEleccionesService = {
      crearEleccion: jest.fn(() => new Promise(() => undefined)),
    };
    mockRpcProviderFactory = {
      getUrls: jest.fn().mockReturnValue(['http://127.0.0.1:8545']),
      create: jest.fn(),
    };
    mockVaultService = {
      getSecret: jest.fn().mockReturnValue(SAMPLE_KEY),
    };
    mockConfigService = {
      get: jest.fn().mockReturnValue(SAMPLE_KEY),
    };

    const configComicioService = new ConfiguracionComicioService(
      {} as never,
      {} as never,
      {} as never,
    );

    service = new DemoComicioService(
      mockEleccionesService as unknown as EleccionesService,
      {} as CategoriasService,
      {} as ListaService,
      {} as CandidatoService,
      {} as OficializacionService,
      {} as PadronService,
      {} as AperturaComicioService,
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
  });

  it('rechaza si falta el archivo del padrón', () => {
    expect(() =>
      service.iniciarCreacionDemo(undefined, {}, { actorId: 'admin' }),
    ).toThrow(BadRequestException);
  });

  it('rechaza si el CSV no tiene columna dni', () => {
    const file = buildCsvFile('email\nana@utn.edu.ar\n');
    expect(() =>
      service.iniciarCreacionDemo(file, {}, { actorId: 'admin' }),
    ).toThrow(BadRequestException);
  });

  it('rechaza DNIs inválidos en excepciones', () => {
    const file = buildCsvFile('dni,email\n30111222,ana@utn.edu.ar\n');
    expect(() =>
      service.iniciarCreacionDemo(
        file,
        { dnisExcluidos: JSON.stringify(['invalido']) },
        { actorId: 'admin' },
      ),
    ).toThrow(BadRequestException);
  });

  it('rechaza con 503 si falta RPC o claves de firma', () => {
    const file = buildCsvFile('dni,email\n30111222,ana@utn.edu.ar\n');
    mockRpcProviderFactory.getUrls.mockReturnValue([]);
    expect(() =>
      service.iniciarCreacionDemo(file, {}, { actorId: 'admin' }),
    ).toThrow(ServiceUnavailableException);

    mockRpcProviderFactory.getUrls.mockReturnValue(['http://127.0.0.1:8545']);
    mockVaultService.getSecret.mockReturnValue(undefined);
    mockConfigService.get.mockReturnValue(undefined);
    expect(() =>
      service.iniciarCreacionDemo(file, {}, { actorId: 'admin' }),
    ).toThrow(ServiceUnavailableException);
  });

  it('inicia el job asíncrono sin almacenar DNIs en claro en el estado ni logs', () => {
    const file = buildCsvFile(
      'dni,email\n30111222,ana@utn.edu.ar\n30222333,bruno@utn.edu.ar\n',
    );
    const job = service.iniciarCreacionDemo(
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

    expect(job.jobId).toBeDefined();
    expect(job.totalSteps).toBe(11);
    expect(['PENDING', 'RUNNING']).toContain(job.status);

    const fetched = service.obtenerEstadoJob(job.jobId);
    expect(fetched.jobId).toBe(job.jobId);
    expect(JSON.stringify(fetched)).not.toContain('30111222');
  });

  it('lanza NotFoundException al consultar un jobId inexistente', () => {
    expect(() =>
      service.obtenerEstadoJob('00000000-0000-0000-0000-000000000000'),
    ).toThrow(NotFoundException);
  });
});
