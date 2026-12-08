import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { OBSERVACION_LOGIN_MAX_LENGTH } from '@/eleccion/constants/observacion-login.constant';
import { MetodoAutenticacion } from '@/eleccion/configuracion-comicio/enums/metodo-autenticacion.enum';
import { TipoVotacion } from '@/eleccion/enums/tipo-votacion.enum';

/**
 * DTO de entrada multipart/form-data para crear un comicio de prueba completo.
 * Los campos complejos (arrays/números) pueden llegar como string JSON desde
 * FormData y son validados/normalizados en el servicio.
 */
export class CrearComicioDemoDto {
  @ApiPropertyOptional({ example: 'Elección Demo Centro de Estudiantes 2026' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  nombre?: string;

  @ApiPropertyOptional({
    example: 'Comicio de prueba con listas, candidatos y padrón precargados.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  descripcion?: string;

  @ApiPropertyOptional({ maxLength: OBSERVACION_LOGIN_MAX_LENGTH })
  @IsOptional()
  @IsString()
  @MaxLength(OBSERVACION_LOGIN_MAX_LENGTH)
  observacionLogin?: string;

  @ApiPropertyOptional({ example: '2026-09-01T10:00:00.000Z' })
  @IsOptional()
  @IsString()
  fechaInicio?: string;

  @ApiPropertyOptional({ example: '2026-09-02T22:00:00.000Z' })
  @IsOptional()
  @IsString()
  fechaFin?: string;

  @ApiPropertyOptional({ enum: TipoVotacion, example: TipoVotacion.POR_LISTA })
  @IsOptional()
  @IsString()
  tipoVotacion?: string;

  @ApiPropertyOptional({
    description: 'JSON array o lista separada por comas de MetodoAutenticacion',
    example: JSON.stringify([MetodoAutenticacion.SSO_INSTITUCIONAL]),
  })
  @IsOptional()
  metodosAutenticacion?: unknown;

  @ApiPropertyOptional({
    description:
      'JSON array o lista separada por comas de DNIs excluidos de la votación automática',
    example: JSON.stringify(['30111222']),
  })
  @IsOptional()
  dnisExcluidos?: unknown;

  @ApiPropertyOptional({
    description:
      'Cantidad opcional de votos a emitir (default: mitad del padrón)',
  })
  @IsOptional()
  cantidadVotos?: unknown;
}
