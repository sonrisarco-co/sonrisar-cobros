# reportes/views.py
from django.shortcuts import render, redirect
from django.http import FileResponse, HttpResponse
from django.db.models import Sum
from django.db.models.functions import TruncDate
from django.utils import timezone
from urllib.parse import quote
from calendar import monthrange
from datetime import date
from decimal import Decimal
import datetime as datetime_module

from pagos.models import Pago, Gasto, DevolucionPaciente
from caja.models import MovimientoCaja
from caja.clasificacion import ingresos_desde_resguardo

from .utils_pdf import generar_pdf_reporte
from .ingresos_pdf import generar_ingresos_anuales_pdf
from django.views.decorators.cache import never_cache


# ---------------------------------------
#  Nombre de los meses
# ---------------------------------------
MESES_ES = [
    "", "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
    "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
]
DIAS_ES = ("Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo")


# ---------------------------------------
#  PROTECCIÓN CON PIN PARA REPORTES
# ---------------------------------------
def _validar_pin_reportes(request):
    """
    Reutiliza el mismo PIN que ya usa caja/validar-pin/.
    Una vez validado, deja Reportes habilitado durante la sesión actual.
    """
    if request.session.get("finanzas_pin_ok"):
        return None

    full_path = request.get_full_path()
    permitido = request.session.get("pin_ok")

    if permitido == full_path:
        request.session.pop("pin_ok", None)
        request.session["finanzas_pin_ok"] = True
        return None

    return redirect(
        f"/caja/validar-pin/?next={quote(full_path)}"
    )


# ---------------------------------------
#  FUNCIÓN PARA OBTENER EL CONTEXTO
# ---------------------------------------
def obtener_contexto_reporte(year, month):

    pagos_mes = Pago.objects.filter(
        fecha__year=year,
        fecha__month=month
    )

    total_pagado = pagos_mes.aggregate(Sum("monto"))["monto__sum"] or 0

    gastos_mes = Gasto.objects.filter(
        fecha__year=year,
        fecha__month=month
    )

    # Una entrega temporal es dinero por recuperar, aunque un registro antiguo
    # conserve la categoría "devolucion_paciente" en Gasto.
    gastos_temporales_ids = DevolucionPaciente.objects.filter(
        tipo=DevolucionPaciente.TIPO_TEMPORAL,
        gasto__fecha__year=year,
        gasto__fecha__month=month,
    ).values_list("gasto_id", flat=True)
    gastos_operativos = gastos_mes.exclude(id__in=gastos_temporales_ids)
    total_gastos = gastos_operativos.aggregate(Sum("monto"))["monto__sum"] or 0
    entregas_temporales = gastos_mes.filter(
        id__in=gastos_temporales_ids
    ).aggregate(Sum("monto"))["monto__sum"] or 0
    pendientes_reintegro = DevolucionPaciente.objects.filter(
        tipo=DevolucionPaciente.TIPO_TEMPORAL,
        reintegrada=False,
        gasto__fecha__year=year,
        gasto__fecha__month=month,
    ).aggregate(Sum("monto"))["monto__sum"] or 0

    gastos_por_categoria = gastos_operativos.values("categoria").annotate(
        total=Sum("monto")
    ).order_by("-total")

    pagos_por_metodo = pagos_mes.values("metodo").annotate(
        total=Sum("monto")
    )

    promedio_por_paciente = pagos_mes.values("paciente").annotate(
        total=Sum("monto")
    )

    ranking_pacientes = pagos_mes.values("paciente").annotate(
        total=Sum("monto")
    ).order_by("-total")[:5]

    movs_mes = MovimientoCaja.objects.filter(
        fecha__year=year,
        fecha__month=month
    )

    entradas = movs_mes.filter(tipo="entrada").aggregate(
        Sum("monto")
    )["monto__sum"] or 0

    entradas_desde_resguardo = ingresos_desde_resguardo(movs_mes).aggregate(
        Sum("monto")
    )["monto__sum"] or 0

    reintegros_temporales = movs_mes.filter(
        tipo="entrada",
        categoria="Reintegro devolución temporal",
    ).aggregate(Sum("monto"))["monto__sum"] or 0
    entradas_resultado = entradas - reintegros_temporales - entradas_desde_resguardo

    salidas = movs_mes.filter(tipo="salida").aggregate(
        Sum("monto")
    )["monto__sum"] or 0

    retiros_personales = movs_mes.filter(
        tipo="salida",
        categoria="Retiro personal",
    ).aggregate(Sum("monto"))["monto__sum"] or 0

    retiros_resguardo = movs_mes.filter(
        tipo="salida",
        categoria="Retiro de resguardo",
    ).aggregate(Sum("monto"))["monto__sum"] or 0

    salidas_operativas = movs_mes.filter(
        tipo="salida",
        afecta_resultado=True,
    ).exclude(
        categoria__in=["Retiro personal", "Retiro de resguardo"],
    ).aggregate(Sum("monto"))["monto__sum"] or 0

    balance_mov = entradas - salidas

    resultado_consultorio = (
        total_pagado
        + entradas_resultado
        - total_gastos
        - salidas_operativas
    )
    resultado_real = (
        resultado_consultorio - retiros_personales
        - entregas_temporales + reintegros_temporales
    )

    contexto = {
        "mes_nombre": MESES_ES[month],
        "year": year,
        "month": month,

        "total_pagado": total_pagado,
        "pagos_por_metodo": pagos_por_metodo,
        "promedio_por_paciente": promedio_por_paciente,
        "ranking_pacientes": ranking_pacientes,

        "entradas": entradas,
        "entradas_resultado": entradas_resultado,
        "entradas_desde_resguardo": entradas_desde_resguardo,
        "reintegros_temporales": reintegros_temporales,
        "entregas_temporales": entregas_temporales,
        "pendientes_reintegro": pendientes_reintegro,
        "salidas": salidas,
        "salidas_operativas": salidas_operativas,
        "retiros_personales": retiros_personales,
        "retiros_resguardo": retiros_resguardo,
        "balance_mov": balance_mov,
        "total_gastos": total_gastos,
        "resultado_consultorio": resultado_consultorio,
        "resultado_real": resultado_real,
        "gastos_por_categoria": gastos_por_categoria,
    }

    return contexto


# ---------------------------------------
#  REPORTE HTML
# ---------------------------------------
def reporte_mensual(request, year, month):
    bloqueo = _validar_pin_reportes(request)
    if bloqueo:
        return bloqueo

    contexto = obtener_contexto_reporte(year, month)
    return render(request, "reportes/mensual.html", contexto)


def _totales_por_dia(pagos):
    return dict(
        pagos.order_by()
        .annotate(dia=TruncDate("fecha"))
        .values("dia")
        .annotate(total=Sum("monto"))
        .values_list("dia", "total")
    )


def ingresos_diarios(request):
    bloqueo = _validar_pin_reportes(request)
    if bloqueo:
        return bloqueo

    hoy = timezone.localdate()
    periodo_ingresado = request.GET.get("periodo", f"{hoy:%Y-%m}")
    try:
        inicio = date.fromisoformat(f"{periodo_ingresado}-01")
    except ValueError:
        inicio = hoy.replace(day=1)
        aviso = "El mes ingresado no es válido. Se muestra el mes actual."
    else:
        aviso = ""

    totales = _totales_por_dia(
        Pago.objects.filter(fecha__year=inicio.year, fecha__month=inicio.month)
    )
    dias = [
        inicio.replace(day=numero)
        for numero in range(1, monthrange(inicio.year, inicio.month)[1] + 1)
    ]
    cero = Decimal("0.00")
    filas = [(dia, DIAS_ES[dia.weekday()], totales.get(dia, cero)) for dia in dias]

    orden = request.GET.get("orden", "fecha")
    if orden in ("mayor", "menor"):
        filas.sort(key=lambda fila: fila[2], reverse=orden == "mayor")

    return render(request, "reportes/ingresos_diarios.html", {
        "periodo": f"{inicio.year:04d}-{inicio.month:02d}",
        "mes_nombre": MESES_ES[inicio.month],
        "year": inicio.year,
        "filas": filas,
        "total": sum(totales.values(), cero),
        "orden": orden,
        "aviso": aviso,
    })


@never_cache
def ingresos_anuales(request):
    bloqueo = _validar_pin_reportes(request)
    if bloqueo:
        return bloqueo

    year_actual = timezone.localdate().year
    try:
        year = int(request.GET.get("year", year_actual))
        if not 1 <= year <= 9999:
            raise ValueError
    except ValueError:
        year = year_actual
        aviso = "El año ingresado no es válido. Se muestra el año actual."
    else:
        aviso = ""

    cero = Decimal("0.00")
    por_fecha = _totales_por_dia(Pago.objects.filter(fecha__year=year))
    meses = []
    for mes, nombre in enumerate(MESES_ES[1:], start=1):
        valores = [
            por_fecha.get(date(year, mes, dia), cero)
            for dia in range(1, monthrange(year, mes)[1] + 1)
        ]
        meses.append({
            "nombre": nombre,
            "valores": valores + [None] * (31 - len(valores)),
            "total": sum(valores, cero),
        })

    filas = list(zip(*(mes["valores"] for mes in meses)))
    total = sum(por_fecha.values(), cero)
    if request.GET.get("formato") == "pdf":
        return FileResponse(
            generar_ingresos_anuales_pdf(year, meses, filas, total),
            filename=f"Ingresos-Sonrisar-{year:04d}.pdf",
            content_type="application/pdf",
        )

    return render(request, "reportes/ingresos_anuales.html", {
        "year": year,
        "aviso": aviso,
        "meses": meses,
        "filas": filas,
        "total": total,
    })


# ---------------------------------------
#  EXPORTAR PDF (ReportLab)
# ---------------------------------------
def exportar_pdf(request, year, month):
    bloqueo = _validar_pin_reportes(request)
    if bloqueo:
        return bloqueo

    contexto = obtener_contexto_reporte(year, month)

    ruta_pdf = generar_pdf_reporte(
        contexto["mes_nombre"],
        year,
        contexto,
    )

    return FileResponse(
        open(ruta_pdf, "rb"),
        filename=f"Reporte_{contexto['mes_nombre']}_{contexto['year']}.pdf",
        content_type="application/pdf"
    )


# ---------------------------------------
#  HOME SIMPLE PARA TEST
# ---------------------------------------
def home(request):
    return HttpResponse("Reportes OK")


def selector_reportes(request):
    bloqueo = _validar_pin_reportes(request)
    if bloqueo:
        return bloqueo

    hoy = datetime_module.date.today()

    if request.method == "POST":
        year = request.POST.get("year")
        month = request.POST.get("month")
        return redirect("reportes:reporte_mensual", year=year, month=month)

    contexto = {
        "year_actual": hoy.year,
        "years": range(hoy.year - 5, hoy.year + 1),
        "months": [
            (1, "Enero"), (2, "Febrero"), (3, "Marzo"), (4, "Abril"),
            (5, "Mayo"), (6, "Junio"), (7, "Julio"), (8, "Agosto"),
            (9, "Septiembre"), (10, "Octubre"), (11, "Noviembre"), (12, "Diciembre")
        ]
    }

    return render(request, "reportes/selector.html", contexto)


def selector(request):
    bloqueo = _validar_pin_reportes(request)
    if bloqueo:
        return bloqueo

    hoy = timezone.localdate()
    years = range(2025, hoy.year + 1)
    meses = list(enumerate(MESES_ES))[1:]

    return render(request, "reportes/selector.html", {
        "years": years,
        "meses": meses,
        "year_actual": hoy.year,
        "mes_actual": hoy.month,
    })
