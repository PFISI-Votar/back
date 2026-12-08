import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export type DemoComicioJobStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED';

export class DemoComicioResultadoListaDto {
  @ApiProperty()
  idLista: number;

  @ApiProperty()
  sigla: string;

  @ApiProperty()
  nombre: string;

  @ApiProperty()
  color: string;

  @ApiProperty()
  votos: number;
}

export class DemoComicioResultDto {
  @ApiProperty()
  idEleccion: number;

  @ApiProperty()
  nombre: string;

  @ApiProperty()
  tipoVotacion: string;

  @ApiProperty({ type: [String] })
  metodosAutenticacion: string[];

  @ApiProperty()
  fechaInicio: string;

  @ApiProperty()
  fechaFin: string;

  @ApiProperty()
  totalPadron: number;

  @ApiProperty()
  votosEmitidos: number;

  @ApiProperty()
  votantesLibres: number;

  @ApiProperty()
  excepcionesSolicitadas: number;

  @ApiProperty()
  excepcionesEnPadron: number;

  @ApiProperty()
  merkleRoot: string;

  @ApiProperty()
  ballotAddress: string;

  @ApiProperty()
  voteRegistryAddress: string;

  @ApiPropertyOptional({ nullable: true })
  auditViewAddress: string | null;

  @ApiProperty({ type: [DemoComicioResultadoListaDto] })
  resultadosPorLista: DemoComicioResultadoListaDto[];

  @ApiProperty()
  votosBlanco: number;

  @ApiProperty()
  votosNulo: number;

  @ApiProperty({ type: [String] })
  txHashesEjemplo: string[];
}

export class DemoComicioJobResponseDto {
  @ApiProperty()
  jobId: string;

  @ApiProperty({ enum: ['PENDING', 'RUNNING', 'COMPLETED', 'FAILED'] })
  status: DemoComicioJobStatus;

  @ApiProperty()
  stepIndex: number;

  @ApiProperty()
  totalSteps: number;

  @ApiProperty()
  stepLabel: string;

  @ApiPropertyOptional({ nullable: true })
  idEleccion: number | null;

  @ApiProperty({ type: [String] })
  logs: string[];

  @ApiPropertyOptional({ type: DemoComicioResultDto, nullable: true })
  result: DemoComicioResultDto | null;

  @ApiPropertyOptional({ nullable: true })
  error: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'Token firmado HMAC para continuar la ejecución paso a paso mientras status sea RUNNING o PENDING',
  })
  stateToken?: string | null;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}
