from decimal import Decimal
from uuid import uuid4
from unittest.mock import patch

from django.core import signing
from django.forms import DecimalField
from django.http import QueryDict
from django.test import RequestFactory, SimpleTestCase, TestCase

from .models import Pago
from .views import _importes_cobro_agrupado, cobro_agrupado


class ImportesAgrupadosTests(SimpleTestCase):
    def validar(self, post=None):
        citas = [{"id": 1, "monto": Decimal("1100.00")}, {"id": 2, "monto": Decimal("8000.00")}]
        campo = DecimalField(min_value=Decimal("0.01"), max_digits=10, decimal_places=2)
        total = _importes_cobro_agrupado(citas, post, campo)
        return total, citas

    def test_precarga_importes_pendientes(self):
        total, citas = self.validar()
        self.assertEqual(total, Decimal("9100.00"))
        self.assertEqual(citas[1]["restante"], Decimal("0"))
        self.assertEqual(citas[1]["monto_input"], "8000.00")

    def test_abono_parcial_y_centimos(self):
        total, citas = self.validar(QueryDict("monto_1=1100&monto_2=3000.75"))
        self.assertEqual(total, Decimal("4100.75"))
        self.assertEqual(citas[1]["monto"], Decimal("3000.75"))
        self.assertEqual(citas[1]["restante"], Decimal("4999.25"))

    def test_limite_importe_firmado_entrada_invalida_o_ausente(self):
        for query in ("monto_1=1100&monto_2=8000.01", "monto_1=1100&monto_2=-1",
                      "monto_1=1100&monto_2=0", "monto_1=1100&monto_2=1.001",
                      "monto_1=1100&monto_2=NaN", "monto_1=1100", "monto_1=1100&monto_2=1&monto_2=2"):
            with self.subTest(query=query):
                total, citas = self.validar(QueryDict(query))
                self.assertIsNone(total)
                self.assertTrue(citas[1]["error_monto"])


class RegistroAbonoAgrupadoTests(TestCase):
    def setUp(self):
        self.factory = RequestFactory()
        self.token = signing.dumps({
            "id": str(uuid4()), "next": "",
            "citas": [
                {"id": 1, "patient_id": 1, "paciente": "Paciente de prueba", "concepto": "Ajuste", "monto": "1100.00", "maximo": "1100.00"},
                {"id": 2, "patient_id": 1, "paciente": "Paciente de prueba", "concepto": "Endodoncia", "monto": "8000.00", "maximo": "8000.00"},
            ],
        }, salt="pagos.cobro-agrupado")

    def post(self, monto):
        request = self.factory.post("/pagos/agrupado/", {
            "seleccion": self.token, "monto_1": "1100", "monto_2": monto,
            "metodo": Pago.TARJETA_DEBITO, "solicitar_cfe": "on", "receptor": "Receptor de prueba",
        })
        with patch("pagos.views.render", side_effect=lambda request, template, context: context), \
             patch("pagos.views._emitir_cfe_y_guardar", return_value=(True, "Simulado")) as emitir:
            context = cobro_agrupado(request)
        return context, emitir

    def test_registra_solo_lo_abonado_y_emite_un_comprobante_por_el_total(self):
        context, emitir = self.post("3000")
        self.assertEqual(Pago.objects.count(), 2)
        principal = Pago.objects.get(cobro_agrupado_id__isnull=False)
        segundo = Pago.objects.get(appointment_id=2)
        self.assertEqual(principal.monto, Decimal("1100.00"))
        self.assertEqual(segundo.monto, Decimal("3000.00"))
        self.assertEqual(segundo.comprobante_agrupado_id, principal.pk)
        self.assertEqual(principal.monto_fiscal, Decimal("4100.00"))
        self.assertEqual(context["total"], Decimal("4100.00"))
        emitir.assert_called_once()

    def test_no_registra_ni_factura_importe_superior_al_pendiente(self):
        context, emitir = self.post("8001")
        self.assertTrue(context["error"])
        self.assertFalse(Pago.objects.exists())
        emitir.assert_not_called()
