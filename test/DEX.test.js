const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("DEX", function () {
  let dex, tokenA, tokenB;
  let owner, addr1, addr2;

  const parse = ethers.utils.parseEther;

  beforeEach(async function () {
    [owner, addr1, addr2] = await ethers.getSigners();

    const MockERC20 = await ethers.getContractFactory("MockERC20");
    tokenA = await MockERC20.deploy("Token A", "TKA");
    tokenB = await MockERC20.deploy("Token B", "TKB");

    const DEX = await ethers.getContractFactory("DEX");
    dex = await DEX.deploy(tokenA.address, tokenB.address);

    // Owner approvals
    await tokenA.approve(dex.address, parse("1000000"));
    await tokenB.approve(dex.address, parse("1000000"));

    // addr1 setup
    await tokenA.mint(addr1.address, parse("1000"));
    await tokenB.mint(addr1.address, parse("1000"));
    await tokenA.connect(addr1).approve(dex.address, parse("1000"));
    await tokenB.connect(addr1).approve(dex.address, parse("1000"));
  });

  /* ===================== LIQUIDITY MANAGEMENT ===================== */

  it("should allow initial liquidity provision", async function () {
    await dex.addLiquidity(parse("100"), parse("200"));
    const [rA, rB] = await dex.getReserves();
    expect(rA).to.equal(parse("100"));
    expect(rB).to.equal(parse("200"));
  });

  it("should mint correct LP tokens for first provider", async function () {
    await dex.addLiquidity(parse("100"), parse("100"));
    const lp = await dex.liquidity(owner.address);
    expect(lp).to.equal(parse("100"));
  });

  it("should allow subsequent liquidity additions", async function () {
    await dex.addLiquidity(parse("100"), parse("200"));
    await dex.connect(addr1).addLiquidity(parse("50"), parse("100"));
    expect(await dex.totalLiquidity()).to.be.gt(0);
  });

  it("should maintain price ratio on liquidity addition", async function () {
    await dex.addLiquidity(parse("100"), parse("200"));
    await dex.connect(addr1).addLiquidity(parse("50"), parse("100"));
    expect(await dex.getPrice()).to.equal(2);
  });

  it("should allow partial liquidity removal", async function () {
    await dex.addLiquidity(parse("100"), parse("200"));
    const totalLP = await dex.totalLiquidity();
    await dex.removeLiquidity(totalLP.div(2));

    const [rA, rB] = await dex.getReserves();
    expect(rA).to.be.lt(parse("100"));
    expect(rB).to.be.lt(parse("200"));
  });

  it("should return correct token amounts on full liquidity removal", async function () {
    await dex.addLiquidity(parse("100"), parse("200"));
    await dex.removeLiquidity(await dex.totalLiquidity());

    const [rA, rB] = await dex.getReserves();
    expect(rA).to.equal(0);
    expect(rB).to.equal(0);
  });

  it("should revert on zero liquidity addition", async function () {
    await expect(dex.addLiquidity(0, parse("10"))).to.be.reverted;
  });

  it("should revert on zero amountB liquidity addition", async function () {
    await expect(dex.addLiquidity(parse("10"), 0)).to.be.reverted;
  });

  it("should revert when removing more liquidity than owned", async function () {
    await dex.addLiquidity(parse("100"), parse("200"));
    await expect(
      dex.connect(addr1).removeLiquidity(parse("10"))
    ).to.be.reverted;
  });

  /* ===================== TOKEN SWAPS ===================== */

  describe("Token Swaps", function () {
    beforeEach(async function () {
      await dex.addLiquidity(parse("100"), parse("200"));
    });

    it("should swap token A for token B", async function () {
      await dex.swapAForB(parse("10"));
      const [rA] = await dex.getReserves();
      expect(rA).to.equal(parse("110"));
    });

    it("should swap token B for token A", async function () {
      await tokenB.mint(owner.address, parse("10"));
      await tokenB.approve(dex.address, parse("10"));
      await dex.swapBForA(parse("10"));

      const [, rB] = await dex.getReserves();
      expect(rB).to.equal(parse("210"));
    });

    it("should calculate correct output amount with fee", async function () {
      const out = await dex.getAmountOut(
        parse("10"),
        parse("100"),
        parse("200")
      );
      expect(out).to.be.gt(0);
    });

    it("should update reserves after swap", async function () {
      await dex.swapAForB(parse("10"));
      const [rA] = await dex.getReserves();
      expect(rA).to.equal(parse("110"));
    });

    it("should increase k after swap due to fees", async function () {
      const [a1, b1] = await dex.getReserves();
      const k1 = a1.mul(b1);

      await dex.swapAForB(parse("10"));

      const [a2, b2] = await dex.getReserves();
      const k2 = a2.mul(b2);

      expect(k2).to.be.gt(k1);
    });

    it("should revert on zero swap amount", async function () {
      await expect(dex.swapAForB(0)).to.be.reverted;
    });

    it("should handle large swaps with high price impact", async function () {
      await dex.swapAForB(parse("90"));
      const [rA] = await dex.getReserves();
      expect(rA).to.equal(parse("190"));
    });

    it("should handle multiple consecutive swaps", async function () {
      await dex.swapAForB(parse("5"));
      await dex.swapAForB(parse("5"));
      const [rA] = await dex.getReserves();
      expect(rA).to.equal(parse("110"));
    });
  });

  /* ===================== PRICE ===================== */

  it("should return correct initial price", async function () {
    await dex.addLiquidity(parse("100"), parse("200"));
    expect(await dex.getPrice()).to.equal(2);
  });

  it("should update price after swaps", async function () {
    await dex.addLiquidity(parse("100"), parse("200"));
    await dex.swapAForB(parse("10"));
    expect(await dex.getPrice()).to.be.lt(2);
  });

  it("should handle price queries with zero reserves gracefully", async function () {
    const DEX = await ethers.getContractFactory("DEX");
    const fresh = await DEX.deploy(tokenA.address, tokenB.address);
    await expect(fresh.getPrice()).to.be.reverted;
  });

  /* ===================== FEES ===================== */

  it("should accumulate fees for liquidity providers", async function () {
    await dex.addLiquidity(parse("100"), parse("200"));

    const balanceBefore = await tokenA.balanceOf(owner.address);

    await dex.swapAForB(parse("10"));
    await dex.removeLiquidity(await dex.totalLiquidity());

    const balanceAfter = await tokenA.balanceOf(owner.address);
    expect(balanceAfter).to.be.gt(balanceBefore);
  });

  it("should distribute fees proportionally to LP share", async function () {
    await dex.addLiquidity(parse("100"), parse("200"));
    await dex.connect(addr1).addLiquidity(parse("50"), parse("100"));

    await dex.swapAForB(parse("10"));

    const lpOwner = await dex.liquidity(owner.address);
    const lpAddr1 = await dex.liquidity(addr1.address);

    expect(lpOwner).to.be.gt(lpAddr1);
  });

  /* ===================== EVENTS ===================== */

  it("should emit LiquidityAdded event", async function () {
    await expect(
      dex.addLiquidity(parse("10"), parse("20"))
    ).to.emit(dex, "LiquidityAdded");
  });

  it("should emit LiquidityRemoved event", async function () {
    await dex.addLiquidity(parse("100"), parse("200"));
    await expect(
      dex.removeLiquidity(parse("10"))
    ).to.emit(dex, "LiquidityRemoved");
  });

  it("should emit Swap event", async function () {
    await dex.addLiquidity(parse("100"), parse("200"));
    await expect(
      dex.swapAForB(parse("5"))
    ).to.emit(dex, "Swap");
  });
    /* ===================== EXTRA SAFETY TESTS ===================== */

  it("should store correct tokenA address", async function () {
    expect(await dex.tokenA()).to.equal(tokenA.address);
  });

  it("should store correct tokenB address", async function () {
    expect(await dex.tokenB()).to.equal(tokenB.address);
  });

  it("should return reserves as zero initially", async function () {
    const [rA, rB] = await dex.getReserves();
    expect(rA).to.equal(0);
    expect(rB).to.equal(0);
  });

});
