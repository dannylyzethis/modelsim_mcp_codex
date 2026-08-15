module and_gate_tb;
  logic a;
  logic b;
  logic y;

  and_gate dut (.a(a), .b(b), .y(y));

  initial begin
    a = 0;
    b = 0;
    #1;
    assert (y == 0) else $fatal(1, "00 failed");

    a = 1;
    b = 1;
    #1;
    assert (y == 1) else $fatal(1, "11 failed");

    $display("MODELSIM_MCP_SMOKE_PASS");
    $finish;
  end
endmodule
